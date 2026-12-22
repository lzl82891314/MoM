import { automaticRecall } from './graph.mjs'
import { clean, excerpt, recentTurns, skipMemory } from './sessions.mjs'
import { unpack } from './store.mjs'

function plainText(value) {
  return value.replace(/<\/?[\w:-]+[^>]*>/gu, '').replace(/\s+/g, ' ').trim()
}

function short(value, length) {
  const text = plainText(clean(value))
  return text.length > length ? text.slice(0, length) + '…' : text
}

function requestText(value) {
  return plainText(value.replace(/^# Files mentioned by the user:[\s\S]*?## My request:\s*/i, ''))
}

const otherSession = /(?:另一个?|另外一个|别的|其他|上一个).{0,5}(?:会话|对话|线程|agent)|\bthe other agent\b/i
const testing = /测试|复测|验证|回归|试了|在测|测了|\b(?:re)?test(?:ing|ed|s)?\b/i

// Keep questions about product behavior on the normal engineering recall path.
export function asksAboutActivity(prompt) {
  const question = requestText(clean(prompt))
  if (question.length > 120 || skipMemory.test(prompt)) return false
  if (/\bwhat (?:was|were|am|are|did|have) (?:i|we|you|the other agent)\b.*\b(?:doing|working on|testing|test|just do)\b/i.test(question)) return true
  const recent = /刚才|刚刚|刚[在做测干让叫]|最近|这会儿|上次|上一轮|(?:我|你|咱|agent|会话).{0,8}(?:现在|正在|当前|今天|之前|在)/i
  const action = /(?:做|干|忙|测试?|验证|排查|调试|改|修复?|查|开发|处理|复现|安排|交代|提交|评审)[了的着过是些]{0,4}(?:什么|啥|哪)|干嘛/
  const task = /(?:什么|啥|哪些)(?:任务|工作|测试|复测)|(?:任务|会话|agent).{0,8}(?:进度|进展|到哪)/i
  return (recent.test(question) || otherSession.test(question)) && (action.test(question) || task.test(question))
}

// A user's request and an agent's report have different evidentiary weight.
// Neither a batch receipt nor a graph revision establishes that work was performed.
export async function recentActivity(db, project, prompt, { session, turn, limit = 3 } = {}) {
  const question = requestText(clean(prompt))
  const { turns, unavailable, truncated } = await recentTurns(db, project, session, turn, otherSession.test(question))
  const aboutTests = testing.test(question)
  const tasks = []
  for (const item of turns) {
    const requests = item.requests.filter(pair => !asksAboutActivity(pair.question.value))
    const messages = requests.map(({ question }) => ({ ...question, value: requestText(question.value) }))
    const index = messages.findIndex(row => row.value && (!aboutTests || testing.test(row.value)))
    if (index < 0) continue
    const later = messages.slice(index + 1)
    tasks.push({ session: item.session, turn: item.turn, workspace: item.workspace, branch: item.branch,
      request: excerpt(messages[index], 260), followUps: later.slice(-2).map(row => excerpt(row, 140)),
      interrupted: item.interrupted || undefined, agentReply: excerpt(requests.at(-1).answer, 180) })
  }
  tasks.sort((a, b) => b.request.time.localeCompare(a.request.time))
  return { tasks: tasks.slice(0, limit), unavailable, truncated: truncated || tasks.length > limit }
}

export function pendingCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM auto_turns WHERE stage = 'ready' AND started <= ?").get(Date.now()).n
}

export function automationStatus(db) {
  const turns = db.prepare(`SELECT COUNT(*) AS queued, SUM(transcript IS NULL) AS missingPath
    FROM auto_turns WHERE stage = 'ready'`).get()
  const activity = db.prepare('SELECT event, seen FROM auto_activity').all()
  const last = db.prepare('SELECT MAX(seen) AS time FROM auto_sessions').get().time
  return { pending: pendingCount(db), queued: turns.queued, missingPath: turns.missingPath ?? 0,
    lastContext: last && new Date(last), lastHooks: Object.fromEntries(activity.map(row => [row.event, new Date(row.seen)])) }
}

// One SQLite statement pins the current records and the generation they describe.
// Git ancestry checks happen after the statement finishes, outside a write lock.
export async function context(db, project, prompt, session, { remember = true, bytes = 0, turn } = {}) {
  const activity = asksAboutActivity(prompt) ? await recentActivity(db, project, prompt, { session, turn }) : undefined
  const workspace = { project: project.name, branch: project.branch, head: project.head?.slice(0, 12) }
  const prior = session && db.prepare('SELECT * FROM auto_sessions WHERE session = ?').get(session)
  const focus = prior ? JSON.parse(prior.focus) : []
  const graph = new Map()
  const changes = []
  let generation = 0
  for (const row of db.prepare('SELECT * FROM current ORDER BY seq').iterate()) {
    generation = Math.max(generation, row.seq)
    const node = unpack(row)
    graph.set(node.id, node)
    if (prior && row.seq > prior.generation) changes.push(node)
  }
  const state = { ...workspace, generation, pending: pendingCount(db), changedSinceLastTurn: changes.length }
  // Leave the session's engineering focus and revision cursor for its next task.
  if (activity) return { ...state, activity, records: [], recent: [] }
  changes.reverse()
  const query = short(prompt.length > 1400 ? prompt.slice(0, 350) + ' ' + prompt.slice(-1049) : prompt, 1400)
  const hits = automaticRecall(graph, project, query, focus, changes)
  const records = []
  const seen = new Map()
  let budget = 2050
  for (const { node, assessment, reason } of hits) {
    const record = { id: node.id, rev: node.rev, reason, assessment, kind: node.kind, level: node.level,
      title: short(node.title, 64), scope: short(node.scope, 58), claim: short(node.claim, 150) }
    if (node.run) {
      record.run = { mode: node.run.mode, result: node.run.result, at: node.run.at,
        version: short(node.run.target.productVersion, 40), executor: short(node.run.executor, 32) }
    }
    if (node.rating) record.rating = node.rating
    const length = JSON.stringify(record).length
    if (length > budget) break
    records.push(record)
    seen.set(node.id, node.rev)
    budget -= length
  }
  const otherChanges = changes.filter(node => !seen.has(node.id))
  const recent = otherChanges.slice(0, 3).map(node => ({ id: node.id, rev: node.rev, state: node.state,
    title: short(node.title, 48) }))
  if (remember && session) {
    for (const [id, rev] of focus) {
      if (!seen.has(id) && graph.has(id)) seen.set(id, rev)
    }
    const now = Date.now()
    db.prepare(`INSERT INTO auto_sessions (session, generation, focus, seen, checkpoint, bytes)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session) DO UPDATE SET
      bytes = CASE WHEN auto_sessions.bytes = 0 THEN excluded.bytes ELSE auto_sessions.bytes END,
      generation = excluded.generation, focus = excluded.focus, seen = excluded.seen
      WHERE excluded.generation >= auto_sessions.generation`)
      .run(session, generation, JSON.stringify([...seen].slice(0, 16)), now, now, bytes)
  }
  return { ...state, records, recent }
}
