import { git } from './project.mjs'

const inactive = new Set(['rejected', 'retired'])
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
function words(text) {
  const lower = text.normalize('NFKC').toLowerCase()
  const terms = new Set(lower.match(/[a-z0-9][a-z0-9._:/-]+/g) ?? [])
  if (lower.trim()) terms.add(lower.trim())
  for (const token of segmenter.segment(lower)) {
    if (token.isWordLike && token.segment.length > 1) terms.add(token.segment)
  }
  return terms
}

function ranked(graph, query) {
  const terms = words(query)
  const matches = []
  for (const node of graph.values()) {
    if (node.state === 'retired') continue
    const label = [node.title, node.id, ...node.work].join(' ').toLowerCase()
    const description = [node.claim, node.why, node.scope, node.source].join(' ').toLowerCase()
    let score = node.id === query ? 100 : 0
    for (const term of terms) {
      if (label.includes(term)) score += 4
      else if (description.includes(term)) score++
    }
    if (score) matches.push({ node, score })
  }
  return matches.sort((a, b) => b.score - a.score || b.node.recorded.localeCompare(a.node.recorded))
}

function edgesOf(graph) {
  const edges = new Map([...graph.keys()].map(id => [id, []]))
  for (const node of graph.values()) {
    const needs = node.needs.flatMap((group, index) => group.map(to => ({
      type: 'needs', to, why: '成立前提', group: index + 1,
    })))
    for (const edge of [...needs, ...node.links]) {
      if (!graph.has(edge.to)) continue
      const changed = node.basis[edge.to] !== graph.get(edge.to).rev
      edges.get(node.id).push({ ...edge, changed })
      edges.get(edge.to).push({ ...edge, to: node.id, reverse: true, changed })
    }
  }
  return edges
}

// Evaluate each alternative separately. A changed basis requires another look,
// even if its replacement currently has the same title or confidence.
function assessment(graph, project, edges) {
  const ancestry = new Map()
  function included(commit) {
    if (!commit) return false
    if (!project.head) return null
    if (!ancestry.has(commit)) {
      const base = git(project.folder, ['merge-base', commit, project.head], true)
      ancestry.set(commit, base ? base === commit : null)
    }
    return ancestry.get(commit)
  }
  const known = new Map()
  function check(node, path = new Set()) {
    if (known.has(node.id)) return known.get(node.id)
    if (path.has(node.id)) return 'cycle'
    if (inactive.has(node.state)) return node.state
    if (node.since && included(node.since) !== true) return 'check-version'
    if (node.until && included(node.until) !== false) return 'check-version'
    if (edges.get(node.id).some(e => e.type === 'conflicts' && !inactive.has(graph.get(e.to).state))) return 'conflict'
    if (node.state !== 'active' || node.kind === 'hypothesis' || ['inferred', 'reported'].includes(node.level)) return 'review'
    path.add(node.id)
    const valid = id => graph.has(id) && graph.get(id).rev === node.basis[id] && check(graph.get(id), path) === 'current'
    const required = node.links.filter(edge => ['depends', 'derived'].includes(edge.type))
    const ok = required.every(edge => valid(edge.to)) &&
      (!node.needs.length || node.needs.some(group => group.every(valid)))
    path.delete(node.id)
    if (ok) known.set(node.id, 'current')
    return ok ? 'current' : 'check-premises'
  }
  return node => check(node)
}

function follow(edge, mode) {
  if (mode === 'recall') return true
  if (['candidate', 'conflicts', 'exception', 'alternative', 'constrains'].includes(edge.type)) return true
  const forward = ['produces', 'provides', 'supports'].includes(edge.type)
  if (edge.type === 'related') return false
  return mode === 'impact' ? Boolean(edge.reverse) !== forward : Boolean(edge.reverse) === forward
}

// Preserve each stored edge once. Reachability uses the same directions as trace and impact.
export function auditGraph(graph, project) {
  const edges = edgesOf(graph)
  const check = assessment(graph, project, edges)
  const nodes = []
  const links = []
  for (const node of graph.values()) {
    const incident = edges.get(node.id)
    const targets = mode => incident.filter(edge => follow(edge, mode)).map(edge => edge.to)
    nodes.push({ ...node, assessment: check(node), trace: targets('trace'), impact: targets('impact') })
    for (const edge of incident) {
      if (!edge.reverse) links.push({ from: node.id, ...edge })
    }
  }
  return { nodes, links }
}

function walk(graph, edges, roots, mode, depth, limit, check) {
  const queue = roots.map(id => ({ id, path: [] }))
  const seen = new Set(roots)
  const records = []
  let truncated = false
  for (const { id, path } of queue) {
    const node = graph.get(id)
    const adjacent = edges.get(id)
    records.push({ ...node, assessment: check(node), path })
    for (const edge of adjacent) {
      if (!follow(edge, mode) || seen.has(edge.to)) continue
      if (queue.length >= limit || path.length >= depth) {
        truncated = true
        continue
      }
      seen.add(edge.to)
      queue.push({ id: edge.to, path: [...path, { from: id, ...edge }] })
    }
  }
  return { records, truncated }
}

// Match work across distinct features without requiring a shared provider or an edge.
function connections(graph, work, roots, check, limit, rejected) {
  const activities = new Set(work.map(value => value.toLowerCase()))
  const candidates = []
  const counterexamples = []
  for (const node of graph.values()) {
    if (roots.includes(node.id) || node.state === 'retired') continue
    const overlap = node.work.filter(value => activities.has(value.toLowerCase()))
    if (node.state === 'rejected') {
      if (overlap.length || rejected.has(node.id)) counterexamples.push(node)
      continue
    }
    if (!overlap.length) continue
    const priority = ['problem', 'workflow', 'hypothesis'].includes(node.kind) ? 1 : 0
    candidates.push({ id: node.id, rev: node.rev, kind: node.kind, scope: node.scope,
      overlap, priority, claim: node.claim, why: node.why, source: node.source,
      check: node.check, assessment: check(node) })
  }
  candidates.sort((a, b) => b.overlap.length - a.overlap.length || b.priority - a.priority)
  return { possibleLinks: candidates.slice(0, limit), counterexamples: counterexamples.slice(0, limit) }
}

export function search(graph, project, mode, query, { work, depth, limit }) {
  const edges = edgesOf(graph)
  const check = assessment(graph, project, edges)
  if (mode !== 'recall') {
    if (!graph.has(query)) throw new Error('没有这个 id，请先 recall 查找。')
    return walk(graph, edges, [query], mode, depth, limit, check)
  }
  const rankedNodes = ranked(graph, query)
  const matches = rankedNodes.filter(m => m.node.state !== 'rejected')
  const rejected = new Set(rankedNodes.filter(m => m.node.state === 'rejected').map(m => m.node.id))
  const roots = matches.slice(0, Math.min(4, limit)).map(result => result.node.id)
  const activities = [...work, ...roots.flatMap(id => graph.get(id).work)]
  const result = walk(graph, edges, roots, mode, depth, limit, check)
  return { ...result, otherMatches: matches.slice(roots.length, roots.length + limit).map(m => m.node.id),
    ...connections(graph, activities, result.records.map(row => row.id), check, limit, rejected) }
}
