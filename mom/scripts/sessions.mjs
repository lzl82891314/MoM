import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { homedir } from 'node:os'
import { createZstdDecompress } from 'node:zlib'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'
import { PassThrough } from 'node:stream'
import { digest, localPath, remoteKey } from './project.mjs'
import { generation, offer } from './store.mjs'

function* walk(folder) {
  if (!existsSync(folder)) return
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name)
    if (entry.isDirectory()) yield* walk(file)
    else if (entry.isFile() && /^rollout-.*\.jsonl(?:\.zst)?$/.test(entry.name)) yield file
  }
}

const sensitive = /password|authorization|bearer |cookie|api[-_ ]?key|密码|凭据|口令|私钥|令牌|token\b|secret|BEGIN .*PRIVATE KEY/i

export const skipMemory = /(?:跳过|禁用|关闭|忽略|别用|不用|(?:不要|不|别)(?:用|使用|读取|调用|查|走|加载))\s*\$?(?:MoM|工程记忆|记忆)|\b(?:skip|disable|ignore|do not use) (?:mom|memory)\b/i
const excludeFromHistory = /(?:不要|禁止|别|不)(?:保存|记录|更新|写入|修改|改|写)\s*(?:任何)?(?:记忆|工程记忆|MoM)|不要记住|\bdo not (?:save|remember)\b/i
const readOnly = /只读|(?:只|仅)(?:做|需)?(?:分析|查看|给(?:我)?结论|看结论)|先不要实现|(?:不要|禁止|别|不)(?:修改|改|写)\s*(?:任何)?文件|(?:打开|查看|审计|显示|生成).{0,12}(?:记忆图谱|认知图谱)|\bread[ -]only\b/i

export function noLearning(prompt) {
  return excludeFromHistory.test(prompt) || readOnly.test(prompt)
}

export function clean(value) {
  return value.replace(/<skill>[\s\S]*?<\/skill>/gi, '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' [代码省略] ')
    .replace(/(?:https?|ssh|jdbc):\S+/gi, '[链接]')
    .split('\n').map(line => sensitive.test(line) ? '[敏感行省略]' : line).join('\n')
    .replace(/[\w+./=-]{45,}/g, '[长串省略]')
    .trim()
}

export function plainText(value) {
  return value.replace(/<\/?[\w:-]+[^>]*>/gu, '').replace(/\s+/g, ' ').trim()
}

function message(event) {
  const p = event.payload
  if (p.type === 'user_message') return { user: true, value: p.message }
  if (p.type === 'agent_message') return { value: p.message, progress: p.phase === 'commentary' }
  const item = p.item
  if (p.type !== 'item_completed' || !item) return null
  const user = item.type === 'UserMessage'
  if (!user && (item.type !== 'AgentMessage' || !['final_answer', 'commentary'].includes(item.phase))) return null
  if (!Array.isArray(item.content)) return null
  const value = item.content.filter(c => c.type === 'text' || c.type === 'Text').map(c => c.text).join('\n')
  return { user, value, id: item.id, progress: !user && item.phase === 'commentary' }
}

function belongs(meta, project) {
  if (meta.thread_source && meta.thread_source !== 'user') return false
  if (typeof meta.source === 'object' || meta.source === 'automation' || !meta.cwd) return false
  if (!project) return true
  const remote = remoteKey(meta.git?.repository_url)
  return remote ? remote === project.id : localPath(meta.cwd) === localPath(project.folder)
}

async function parse(file, project, includeProgress = false) {
  const output = new PassThrough()
  const input = createReadStream(file)
  const stream = file.endsWith('.zst') ? pipeline(input, createZstdDecompress(), output) : pipeline(input, output)
  const done = stream.catch(error => error)
  const reader = createInterface({ input: output, crlfDelay: Infinity })
  const rows = []
  const interrupted = new Map()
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
      if (!header.includes('"event_msg"') || !/"(?:UserMessage|AgentMessage|user_message|agent_message|turn_aborted)"/.test(header)) continue
      let event
      try { event = JSON.parse(line) } catch { invalid++; continue }
      const p = event.payload
      if (event.type !== 'event_msg' || !p || (p.thread_id && p.thread_id !== meta.id)) continue
      if (p.type === 'turn_aborted') {
        interrupted.set(p.turn_id, Date.parse(event.timestamp))
        continue
      }
      const msg = message(event)
      if (msg?.progress && !includeProgress) continue
      if (typeof msg?.value !== 'string' || !Number.isFinite(Date.parse(event.timestamp))) continue
      const value = clean(msg.value)
      if (!value || /^# AGENTS\.md instructions|^<subagent_notification>|^\[MoM:finish\]/.test(value)) continue
      const time = new Date(event.timestamp).getTime()
      if (!project) {
        rows.push({ time, user: !!msg.user, turn: p.turn_id })
        continue
      }
      const id = digest(JSON.stringify([msg.id ?? time, !!msg.user, value]))
      rows.push({ id, time, user: !!msg.user, progress: msg.progress, value, line: lineNumber, turn: p.turn_id })
    }
    const error = await done
    if (error) throw error
    if (!meta) throw new Error('空会话')
    return { rows, meta, invalid, interrupted }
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

function pairs(rows, automatic = false) {
  const turns = []
  const excluded = new Set(rows.filter(row => row.user && row.turn && row.value &&
    (skipMemory.test(row.value) || excludeFromHistory.test(row.value))).map(row => row.turn))
  let previous
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row.user) continue
    const skip = row.turn ? excluded.has(row.turn) : skipMemory.test(row.value) || excludeFromHistory.test(row.value)
    if (skip || (automatic && readOnly.test(row.value))) {
      previous = undefined
      continue
    }
    const reply = rows[i + 1]
    const answer = reply && !reply.user && (!row.turn || reply.turn === row.turn) ? reply : null
    turns.push({ question: row, answer, previous })
    previous = answer ?? row
  }
  return turns
}

function material(meta, key, pair, includeAnswer) {
  return { key, session: meta.id, branch: meta.git?.branch, commit: meta.git?.commit_hash,
    question: excerpt(pair.question, 1000), answer: includeAnswer ? excerpt(pair.answer, 700) : undefined,
    context: excerpt(pair.previous, 240) }
}

// A thread can span several rollouts. Acknowledged turns no longer hold a path.
function turnReader(project, includeProgress = false) {
  const root = process.env.CODEX_HOME || join(homedir(), '.codex')
  const folders = ['sessions', 'archived_sessions'].map(name => join(root, name))
  const loaded = new Map()
  let files
  function* candidates({ session, transcript }) {
    if (transcript && folders.some(folder => localPath(transcript).startsWith(localPath(folder) + sep)) &&
        /^rollout-.*\.jsonl(?:\.zst)?$/.test(basename(transcript)) && existsSync(transcript)) yield transcript
    files ??= folders.flatMap(folder => [...walk(folder)]).sort().reverse()
    for (const file of files) {
      if (basename(file).includes(session) && (!transcript || localPath(file) !== localPath(transcript))) yield file
    }
  }
  return async row => {
    for (const file of candidates(row)) {
      const key = localPath(file)
      if (!loaded.has(key)) loaded.set(key, await parse(file, project, includeProgress).catch(() => null))
      const source = loaded.get(key)
      if (source?.meta.id === row.session && source.rows.some(msg => msg.user && msg.turn === row.turn)) {
        return source
      }
    }
  }
}

function requestExcerpt(row, length) {
  const value = row.value.replace(/^# Files mentioned by the user:[\s\S]*?## My request:\s*/i, '')
  return excerpt({ ...row, value: plainText(value) }, length)
}

// Opt-outs apply to the whole turn, including messages after a historical cutoff.
function activityTask(db, row, source, { start, end, detail }) {
  const messages = source.rows.filter(msg => msg.turn === row.turn)
  const requests = messages.filter(msg => msg.user)
  if (requests.some(msg => skipMemory.test(msg.value) || noLearning(msg.value))) return null
  const visible = requests.filter(msg => msg.time >= start && msg.time < end)
  if (!visible.length) return null
  // A steering message or opt-out may have withdrawn the receipt during the file read.
  if (!db.prepare('SELECT 1 FROM auto_turns WHERE ticket = ?').get(row.ticket)) return null

  const last = visible.at(-1)
  const replies = messages.filter(msg => !msg.user && msg.line > last.line && msg.time < end)
  const aborted = source.interrupted.get(row.turn)
  const length = detail ? 2000 : 200
  const followUps = visible.slice(1)
  return {
    session: row.session, turn: row.turn, workspace: basename(source.meta.cwd), branch: source.meta.git?.branch,
    updated: new Date(last.time).toISOString(), requestCount: visible.length,
    request: requestExcerpt(visible[0], length),
    followUps: (detail ? followUps : followUps.slice(-2)).map(msg => requestExcerpt(msg, length)),
    progress: detail ? excerpt(replies.findLast(msg => msg.progress), 600) : undefined,
    agentReply: excerpt(replies.findLast(msg => !msg.progress), detail ? 2000 : 180),
    interrupted: aborted < end || undefined,
    interruptedAt: aborted < end ? new Date(aborted) : undefined,
  }
}

export async function listActivity(db, project, { start, end, limit, session, excludeSession, workspace }) {
  const read = turnReader(project)
  // The queue can reschedule a receipt. Filter and order by the original messages.
  const rows = db.prepare('SELECT * FROM auto_turns WHERE started >= ? ORDER BY started DESC').all(start)
  const tasks = []
  let unavailable = 0
  for (const row of rows) {
    if (row.session === excludeSession || (session !== undefined && row.session !== session)) continue
    const source = await read(row).catch(() => null)
    if (!source) {
      unavailable++
      continue
    }
    if (workspace !== undefined && basename(source.meta.cwd) !== workspace) continue
    const task = activityTask(db, row, source, { start, end, detail: false })
    if (task) tasks.push(task)
  }
  tasks.sort((a, b) => b.updated.localeCompare(a.updated))
  return { from: new Date(start), before: new Date(end), tasks: tasks.slice(0, limit),
    unavailable, truncated: tasks.length > limit }
}

export async function getActivity(db, project, { turn, session, end }) {
  const rows = db.prepare('SELECT * FROM auto_turns WHERE turn = ? AND (? IS NULL OR session = ?)')
    .all(turn, session ?? null, session ?? null)
  if (rows.length > 1) throw new Error('同一轮次有多个来源，请指定 --session。')
  const row = rows[0]
  const read = turnReader(project, true)
  const source = row && await read(row)
  const task = source && activityTask(db, row, source, { start: -Infinity, end, detail: true })
  if (!task) throw new Error('此项目在指定时间内没有该轮可读取的消息，请核对会话、轮次和来源。')
  return task
}

export async function inbox(db, project, limit) {
  const read = turnReader(project)
  const base = generation(db)
  const ready = db.prepare(`SELECT * FROM auto_turns WHERE stage = 'ready' AND started <= ?
    ORDER BY priority DESC, started LIMIT ?`).all(Date.now(), limit + 8)
  // A missing or moving transcript should not permanently occupy the front of the queue.
  const defer = db.prepare("UPDATE auto_turns SET started = ? WHERE ticket = ? AND stage = 'ready'")
  const processed = db.prepare('SELECT 1 FROM processed WHERE event = ?')
  const skipped = []
  const items = []
  const tickets = []
  const events = new Set()
  for (const row of ready) {
    if (tickets.length >= limit) break
    const session = await read(row).catch(() => null)
    const turns = session
      ? pairs(session.rows, true).filter(pair => pair.question.turn === row.turn) : []
    if (!turns.length) {
      defer.run(Date.now() + 60 * 60000, row.ticket)
      skipped.push({ session: row.session, turn: row.turn })
      continue
    }
    tickets.push(row.ticket)
    for (const pair of turns) {
      const key = digest(pair.question.id + (pair.answer?.id ?? ''))
      if (events.has(key) || processed.get(key)) continue
      events.add(key)
      items.push({ turn: row.turn, ...material(session.meta, key, pair, true) })
    }
  }
  const token = tickets.length ? offer(db, { base, turns: tickets, events: [...events] }) : undefined
  return { base, token, items, skipped }
}

// Index only message fingerprints and times. Fetch text again for the selected batch.
function indexFor(db, project) {
  const read = db.prepare('SELECT items FROM session_index WHERE file = ? AND stamp = ?')
  const write = db.prepare('INSERT OR REPLACE INTO session_index VALUES (?,?,?)')
  return async file => {
    const stat = statSync(file)
    const stamp = `v3:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
    const key = digest(file + localPath(project.folder))
    const cached = read.get(key, stamp)
    if (cached) return JSON.parse(cached.items)
    const result = await parse(file, project)
    const items = result && { invalid: result.invalid, session: result.meta.id, pairs: pairs(result.rows).map(({ question, answer }) => ({
      q: question.id, start: question.time, a: answer?.id, end: answer?.time, turn: question.turn,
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
  const tracked = db.prepare('SELECT stage FROM auto_turns WHERE session = ? AND turn = ?')
  const counts = { scanned: 0, matched: 0, pending: 0, processed: 0, inProgress: 0, malformed: 0 }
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
      const stage = turn.turn && tracked.get(result.session, turn.turn)?.stage
      if (stage === 'open') {
        counts.inProgress++
        continue
      }
      if (processed.get(key) || stage === 'done') {
        counts.processed++
        continue
      }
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
    items.push(material(meta, turn.key, pair, turn.answer))
  }
  const token = offer(db, { events: items.map(item => item.key) })
  return { ...summary, token, items }
}
