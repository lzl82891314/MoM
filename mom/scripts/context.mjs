import { automaticRecall } from './graph.mjs'
import { clean } from './sessions.mjs'
import { unpack } from './store.mjs'

function short(value, length) {
  const text = clean(value).replace(/<\/?[\w:-]+[^>]*>/gu, '').replace(/\s+/g, ' ').trim()
  return text.length > length ? text.slice(0, length) + '…' : text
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
export function context(db, project, prompt, session, { remember = true, bytes = 0 } = {}) {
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
  changes.reverse()
  const query = short(prompt.length > 1400 ? prompt.slice(0, 350) + ' ' + prompt.slice(-1049) : prompt, 1400)
  const hits = automaticRecall(graph, project, query, focus, changes)
  const records = []
  const seen = new Map()
  let budget = 2050
  for (const { node, assessment, reason } of hits) {
    const record = { id: node.id, rev: node.rev, reason, assessment, kind: node.kind, level: node.level,
      title: short(node.title, 64), scope: short(node.scope, 58), claim: short(node.claim, 150) }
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
  return { project: project.name, branch: project.branch, head: project.head?.slice(0, 12), generation,
    pending: pendingCount(db), records, changedSinceLastTurn: changes.length, recent }
}
