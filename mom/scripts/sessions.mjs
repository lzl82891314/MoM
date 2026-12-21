import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createZstdDecompress } from 'node:zlib'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'
import { PassThrough } from 'node:stream'
import { digest, localPath, remoteKey } from './project.mjs'
import { offer } from './store.mjs'

function* walk(folder) {
  if (!existsSync(folder)) return
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name)
    if (entry.isDirectory()) yield* walk(file)
    else if (entry.isFile() && /^rollout-.*\.jsonl(?:\.zst)?$/.test(entry.name)) yield file
  }
}

const sensitive = /password|authorization|bearer |cookie|api[-_ ]?key|密码|凭据|口令|私钥|令牌|token\b|secret|BEGIN .*PRIVATE KEY/i

function clean(value) {
  return value.replace(/<skill>[\s\S]*?<\/skill>/gi, '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' [代码省略] ')
    .replace(/(?:https?|ssh|jdbc):\S+/gi, '[链接]')
    .split('\n').map(line => sensitive.test(line) ? '[敏感行省略]' : line).join('\n')
    .replace(/[\w+./=-]{45,}/g, '[长串省略]')
    .trim()
}

function message(event) {
  const p = event.payload
  if (p.type === 'user_message') return { user: true, value: p.message }
  if (p.type === 'agent_message' && p.phase !== 'commentary') return { value: p.message }
  const item = p.item
  if (p.type !== 'item_completed' || !item) return null
  const user = item.type === 'UserMessage'
  if (!user && (item.type !== 'AgentMessage' || item.phase !== 'final_answer')) return null
  if (!Array.isArray(item.content)) return null
  const value = item.content.filter(c => c.type === 'text' || c.type === 'Text').map(c => c.text).join('\n')
  return { user, value, id: item.id }
}

function belongs(meta, project) {
  if (meta.thread_source && meta.thread_source !== 'user') return false
  if (typeof meta.source === 'object' || meta.source === 'automation' || !meta.cwd) return false
  if (!project) return true
  const remote = remoteKey(meta.git?.repository_url)
  return remote ? remote === project.id : localPath(meta.cwd) === localPath(project.folder)
}

async function parse(file, project) {
  const output = new PassThrough()
  const streams = [createReadStream(file)]
  if (file.endsWith('.zst')) streams.push(createZstdDecompress())
  const done = pipeline(...streams, output).catch(error => error)
  const reader = createInterface({ input: output, crlfDelay: Infinity })
  const rows = []
  let meta
  let lineNumber = 0
  let invalid = 0
  try {
    for await (const line of reader) {
      lineNumber++
      const header = line.slice(0, 480)
      if (!meta) {
        if (!line.trim()) continue
        const raw = JSON.parse(line)
        if (raw.type !== 'session_meta') throw new Error('找不到会话元数据')
        meta = raw.payload
        if (!belongs(meta, project)) return null
        continue
      }
      if (!header.includes('"event_msg"') || !/"(?:UserMessage|AgentMessage|user_message|agent_message)"/.test(header)) continue
      let event
      try { event = JSON.parse(line) } catch { invalid++; continue }
      const p = event.payload
      if (event.type !== 'event_msg' || !p || (p.thread_id && p.thread_id !== meta.id)) continue
      const msg = message(event)
      if (typeof msg?.value !== 'string' || !Number.isFinite(Date.parse(event.timestamp))) continue
      const value = clean(msg.value)
      if (!value || /^# AGENTS\.md instructions|^<subagent_notification>/.test(value)) continue
      const time = new Date(event.timestamp).getTime()
      if (!project) {
        rows.push({ time, user: !!msg.user, turn: p.turn_id })
        continue
      }
      const id = digest(JSON.stringify([msg.id ?? time, !!msg.user, value]))
      rows.push({ id, time, user: !!msg.user, value, line: lineNumber, turn: p.turn_id })
    }
    const error = await done
    if (error) throw error
    if (!meta) throw new Error('空会话')
    return { rows, meta, invalid }
  } finally {
    reader.close()
    output.destroy()
    await done
  }
}

function excerpt(row, length) {
  if (!row) return undefined
  const text = row.value.length <= length ? row.value :
    row.value.slice(0, Math.ceil(length * 0.65)) + ' … ' + row.value.slice(-Math.floor(length * 0.35))
  return { line: row.line, time: new Date(row.time).toISOString(), text }
}

function pairs(rows) {
  const turns = []
  let previous
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row.user) continue
    const reply = rows[i + 1]
    const answer = reply && !reply.user && (!row.turn || reply.turn === row.turn) ? reply : null
    turns.push({ question: row, answer, previous })
    previous = answer ?? row
  }
  return turns
}

// Index only message fingerprints and times. Fetch text again for the selected batch.
function indexFor(db, project) {
  const read = db.prepare('SELECT items FROM session_index WHERE file = ? AND stamp = ?')
  const write = db.prepare('INSERT OR REPLACE INTO session_index VALUES (?,?,?)')
  return async file => {
    const stat = statSync(file)
    const stamp = `v2:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
    const key = digest(file + localPath(project.folder))
    const cached = read.get(key, stamp)
    if (cached) return JSON.parse(cached.items)
    const result = await parse(file, project)
    const items = result && { invalid: result.invalid, pairs: pairs(result.rows).map(({ question, answer }) => ({
      q: question.id, start: question.time, a: answer?.id, end: answer?.time,
    })) }
    if (!items?.invalid) write.run(key, stamp, JSON.stringify(items))
    return items
  }
}

async function* scan(directory, read, counts, skipped) {
  const root = directory || process.env.CODEX_HOME || join(homedir(), '.codex')
  const sources = ['sessions', 'archived_sessions'].map(name => join(root, name))
  if (!sources.some(existsSync)) throw new Error('找不到 Codex 会话目录。')
  for (const file of sources.flatMap(path => [...walk(path)]).sort()) {
    let result
    try {
      result = await read(file)
      counts.scanned++
    } catch {
      skipped.push(file.split(/[\\/]/).at(-1))
      continue
    }
    if (!result) continue
    counts.malformed += result.invalid
    yield { file, result }
  }
}

function inWindow(question, answer, start, end) {
  return question < end && (question >= start || (answer >= start && answer < end))
}

// Enumerate workspaces before choosing a project. No messages go into a project database here.
export async function listProjects({ start, end, directory }) {
  const counts = { scanned: 0, matched: 0, malformed: 0 }
  const skipped = []
  const groups = new Map()
  for await (const { result } of scan(directory, parse, counts, skipped)) {
    const { meta, rows } = result
    if (!pairs(rows).some(({ question, answer }) => inWindow(question.time, answer?.time, start, end))) continue
    counts.matched++
    const id = remoteKey(meta.git?.repository_url) ?? digest('path:' + localPath(meta.cwd))
    if (!groups.has(id)) groups.set(id, { id, sessions: 0, folders: [] })
    const group = groups.get(id)
    group.sessions++
    if (!group.folders.includes(meta.cwd)) group.folders.push(meta.cwd)
  }
  return { from: new Date(start), before: new Date(end), counts, skipped, projects: [...groups.values()] }
}

export async function history(db, project, { start, end, limit, overview, directory }) {
  const processed = db.prepare('SELECT 1 FROM processed WHERE event = ?')
  const counts = { scanned: 0, matched: 0, pending: 0, processed: 0, malformed: 0 }
  const seen = new Set()
  const skipped = []
  const pending = []
  for await (const { file, result } of scan(directory, indexFor(db, project), counts, skipped)) {
    let matched = false
    for (const turn of result.pairs) {
      if (!inWindow(turn.start, turn.end, start, end)) continue
      const answer = turn.end < end ? turn.a : null
      matched = true
      const key = digest(turn.q + (answer ?? ''))
      if (seen.has(key)) continue
      seen.add(key)
      if (processed.get(key)) { counts.processed++; continue }
      counts.pending++
      if (overview) continue
      pending.push({ file, key, question: turn.q, answer, time: turn.start })
    }
    if (matched) counts.matched++
  }
  const summary = { from: new Date(start), before: new Date(end), counts, skipped }
  if (overview || !pending.length) return summary
  const selected = pending.sort((a, b) => a.time - b.time).slice(0, limit)
  const loaded = new Map()
  const items = []
  for (const turn of selected) {
    if (!loaded.has(turn.file)) loaded.set(turn.file, await parse(turn.file, project))
    const { rows, meta } = loaded.get(turn.file)
    const pair = pairs(rows).find(entry => entry.question.id === turn.question)
    if (!pair || (turn.answer && pair.answer?.id !== turn.answer)) throw new Error('会话内容已变化，请重新读取。')
    items.push({ key: turn.key, session: meta.id, branch: meta.git?.branch, commit: meta.git?.commit_hash,
      question: excerpt(pair.question, 1000), answer: turn.answer ? excerpt(pair.answer, 700) : undefined,
      context: excerpt(pair.previous, 240) })
  }
  const token = offer(db, { events: items.map(item => item.key) })
  return { ...summary, token, items }
}
