import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { auditGraph } from './graph.mjs'
import { generation, transaction, unpack, version } from './store.mjs'

function readSnapshot(db, project, at) {
  const graph = new Map()
  const revisions = db.prepare(`SELECT seq, rev, recorded, content FROM revisions
    WHERE (? IS NULL OR recorded <= ?) ORDER BY seq`)
  let last = 0
  for (const row of revisions.iterate(at, at)) {
    const item = unpack(row)
    const { history = [], ...previous } = graph.get(item.id) ?? {}
    if (previous.rev) history.push(previous)
    graph.set(item.id, { ...item, history })
    last = row.seq
  }
  const { name, branch, head } = project
  return { name, branch, head, at, generation: last, version, created: new Date().toISOString(),
    ...auditGraph(graph, project) }
}

function asset(name) {
  return readFileSync(new URL(`../assets/graph/${name}`, import.meta.url), 'utf8')
}

function documentFor(data) {
  // Treat the entire journal as text, including literal closing script tags and substitution tokens.
  const parts = {
    nonce: randomUUID(),
    style: asset('graph.css'),
    data: JSON.stringify(data).replaceAll('<', '\\u003c'),
    script: ['model.js', 'layout.js', 'canvas.js', 'inspector.js', 'app.js'].map(asset).join('\n'),
  }
  return asset('index.html').replace(/{{(nonce|style|data|script)}}/g, (_, key) => parts[key])
}

export function renderGraph(db, project, at = null) {
  const filename = at ? `graph-${at.replaceAll(':', '-')}.html` : 'graph.html'
  const path = join(project.data, filename)
  const data = readSnapshot(db, project, at)
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, documentFor(data), { flag: 'wx', mode: 0o600 })
    // Only hold the writer lock while publishing. A slower render must not replace a newer graph.
    transaction(db, () => {
      if (!at && generation(db) !== data.generation) throw new Error('认知已更新，请重新执行 graph。')
      renameSync(temp, path)
    })
  } finally {
    rmSync(temp, { force: true })
  }
  return { path, at, generation: data.generation, nodes: data.nodes.length, links: data.links.length }
}

// Refresh only projects where the user has already requested the current map.
export function refreshGraph(db, project) {
  if (!existsSync(join(project.data, 'graph.html'))) return
  try {
    renderGraph(db, project)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(`记忆已保存，图谱刷新失败。请重新执行 graph。${reason}`)
  }
}
