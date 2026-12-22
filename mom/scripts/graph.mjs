import { git } from './project.mjs'
import { evaluateExperience, procedures, runtimeKinds, validateContext } from './experience.mjs'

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

const conversational = new Set(['帮我', '现在', '一个', '这个', '那个', '进行', '一下', '请问', '如何', '继续', '可以',
  '是否', '每个', '我们', '还是', '应该', '需要', '使用', '问题', '功能', '当前', '修复', '实现', 'the', 'and', 'fix', 'please'])

function promptTerms(query, graph) {
  const terms = words(query)
  const tokens = [...segmenter.segment(query.toLowerCase())]
  for (let index = 1; index < tokens.length; index++) {
    const first = tokens[index - 1].segment
    const second = tokens[index].segment
    if (/^\p{Script=Han}{2}$/u.test(first + second)) terms.add(first + second)
  }
  for (const term of conversational) terms.delete(term)
  // Prefer distinguishing terms over a feature name shared by dozens of records.
  const labels = [...graph.values()].filter(node => !runtimeKinds.has(node.kind))
    .map(node => [node.title, ...node.work].join(' ').toLowerCase())
  const weights = new Map()
  for (const term of terms) {
    const count = labels.filter(label => label.includes(term)).length
    weights.set(term, Math.log(1 + (1 + labels.length) / (count + 1)))
  }
  return weights
}

function ranked(graph, query, automatic = false) {
  const terms = automatic ? promptTerms(query, graph) : new Map([...words(query)].map(term => [term, 1]))
  const matches = []
  for (const node of graph.values()) {
    if (!automatic && node.state === 'retired') continue
    const label = [node.title, node.id, ...node.work].join(' ').toLowerCase()
    const details = [node.claim, node.why, node.scope]
    if (node.procedure) details.push(node.check, node.procedure.symptom, node.procedure.executor,
      ...node.procedure.steps, ...(node.procedure.inputs ?? []))
    if (node.run) details.push(node.run.intent, node.run.executor, node.run.target.productVersion,
      ...node.run.preconditions, ...node.run.expected, ...node.run.observed, ...node.run.steps)
    const description = details.join(' ').toLowerCase()
    const source = node.source.toLowerCase()
    let score = node.id === query || (automatic && terms.has(node.id.toLowerCase())) ? 100 : 0
    for (const [term, weight] of terms) {
      if (label.includes(term)) score += 4 * weight
      else if (description.includes(term)) score += weight
      else if (source.includes(term) && (!automatic || /[a-z]+-\d+/.test(term))) score++
    }
    if (score) matches.push({ node, score })
  }
  return matches.sort((a, b) => b.score - a.score || b.node.recorded.localeCompare(a.node.recorded))
}

// Consult prior hits even on short follow-ups. Losing a premise or retiring a
// previous hit must be visible even though it is no longer a normal search root.
export function automaticRecall(graph, project, query, focus, changes) {
  const edges = edgesOf(graph)
  const { check } = assessment(graph, project, edges)
  const result = new Map()
  function add(node, reason) {
    if (!node || result.size >= 12 || result.has(node.id)) return
    result.set(node.id, { node, reason, assessment: check(node) })
  }
  const prior = focus.map(([id]) => graph.get(id)).filter(Boolean)
  const matches = ranked(graph, query, true)
  const hits = rootsFor(matches, 3)
  const roots = hits.length ? hits : prior.slice(0, 5)
  const relevant = new Set([...prior, ...roots].flatMap(node => [node.id, ...edges.get(node.id).map(edge => edge.to)]))
  const work = new Set(roots.flatMap(node => node.work))
  const ongoing = new Set([...work, ...prior.flatMap(node => node.work)])
  const updated = changes.filter(node => relevant.has(node.id) || node.work.some(value => ongoing.has(value)))
  const revised = focus.filter(([id, rev]) => graph.get(id)?.rev !== rev)
  add(hits[0], revised.some(([id]) => id === hits[0]?.id) ? '先前引用已修订' : '本轮命中')
  for (const [id] of revised) add(graph.get(id), '先前引用已修订')
  const updates = new Set(updated.map(item => item.id))
  const affected = prior.find(node => node.procedure && edges.get(node.id).some(edge => updates.has(edge.to)))
  if (affected) add(affected, '运行依据已更新')
  const concern = updated.find(node => node.run?.result === 'failed' || ['wrong', 'outdated'].includes(node.rating))
  if (concern) add(concern, '核对运行反例')
  for (const node of updated.slice(0, 2)) add(node, '共享库更新')
  for (const node of roots) {
    const reason = hits.length ? '本轮命中' : '上轮线索'
    add(node, inactive.has(node.state) ? '旧结论，仅供核对' : reason)
    for (const edge of edges.get(node.id)) {
      if (edge.type === 'conflicts' || edge.changed) add(graph.get(edge.to), edge.changed ? '关联已修订' : '冲突')
    }
  }
  const neighbours = roots.flatMap(node => edges.get(node.id)).filter(edge => !result.has(edge.to))
  const downstream = neighbours.filter(edge => follow(edge, 'impact') && !inactive.has(graph.get(edge.to).state))
  const consumer = downstream.find(edge => edge.type === 'consumes' && graph.get(edge.to).kind === 'workflow')
  if (consumer) add(graph.get(consumer.to), '下游消费方')
  for (const edge of neighbours) {
    const target = graph.get(edge.to)
    if (edge.type === 'related' && target.kind === 'problem') add(target, '关联问题，核对时效')
  }
  for (const { node, score } of matches) {
    if (score < matches[0].score * 0.75) break
    if (inactive.has(node.state)) add(node, '历史或反例，不能直接采用')
  }
  const related = [...graph.values()].filter(node => !result.has(node.id) && !inactive.has(node.state) &&
    ['problem', 'hypothesis', 'workflow'].includes(node.kind))
    .map(node => ({ node, overlap: node.work.filter(value => work.has(value)).length }))
    .sort((a, b) => b.overlap - a.overlap)[0]
  if (related?.overlap) add(related.node, '动作相同，核实联动')
  if (!consumer && downstream.length) add(graph.get(downstream[0].to), '反查影响')
  for (const node of roots) {
    for (const edge of edges.get(node.id)) {
      if (follow(edge, 'trace')) add(graph.get(edge.to), '依据或约束')
    }
  }
  if (!roots.length) {
    for (const node of graph.values()) {
      if (result.size >= 2) break
      if (node.state === 'active' && ['principle', 'preference'].includes(node.kind)) add(node, '工程约定')
    }
  }
  return [...result.values()]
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
function assessment(graph, project, edges, context) {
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
  const evaluations = new Map()
  function evaluate(node, path) {
    if (!evaluations.has(node.id)) {
      const eligible = item => check(item, path) === 'recorded'
      evaluations.set(node.id, evaluateExperience(node, graph, edges.get(node.id), eligible, context))
    }
    return evaluations.get(node.id)
  }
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
    let result = ok ? 'current' : 'check-premises'
    // Historical observations can validate a procedure but cannot satisfy general premises.
    if (ok && (node.run || node.rating)) result = 'recorded'
    if (ok && node.procedure) result = evaluate(node, path).status
    path.delete(node.id)
    if (result === 'current' || result === 'recorded') known.set(node.id, result)
    return result
  }
  function describe(node) {
    const result = { assessment: check(node) }
    if (node.procedure) result.experience = evaluate(node, new Set([node.id])).experience
    return result
  }
  return { check, describe }
}

function follow(edge, mode) {
  if (mode === 'recall') return true
  if (['candidate', 'conflicts', 'exception', 'alternative', 'constrains'].includes(edge.type)) return true
  const forward = ['produces', 'provides', 'supports', 'verifies', 'rates'].includes(edge.type)
  if (edge.type === 'related') return false
  return mode === 'impact' ? Boolean(edge.reverse) !== forward : Boolean(edge.reverse) === forward
}

// Layer membership describes a memory's role, independent of its verification status.
function memoryLayer(kind) {
  if (procedures.has(kind)) return 'experience'
  if (runtimeKinds.has(kind)) return 'evidence'
  return 'knowledge'
}

// Preserve each stored edge once. Reachability uses the same directions as trace and impact.
export function auditGraph(graph, project) {
  const edges = edgesOf(graph)
  const { describe } = assessment(graph, project, edges)
  const nodes = []
  const links = []
  for (const node of graph.values()) {
    const incident = edges.get(node.id)
    const targets = mode => incident.filter(edge => follow(edge, mode)).map(edge => edge.to)
    nodes.push({ ...node, layer: memoryLayer(node.kind), ...describe(node), trace: targets('trace'), impact: targets('impact') })
    for (const edge of incident) {
      if (!edge.reverse) links.push({ from: node.id, ...edge })
    }
  }
  return { nodes, links }
}

function walk(graph, edges, roots, mode, depth, limit, describe) {
  const queue = roots.map(id => ({ id, path: [] }))
  const seen = new Set(roots)
  const records = []
  let truncated = false
  for (const { id, path } of queue) {
    const node = graph.get(id)
    const adjacent = edges.get(id)
    records.push({ ...node, ...describe(node), path })
    // Leave room for decisions, consumers and counterexamples ahead of repeated reports.
    const report = edge => Boolean(graph.get(edge.to).run || graph.get(edge.to).rating)
    const ordered = mode === 'recall' ? adjacent.toSorted((a, b) => Number(report(a)) - Number(report(b))) : adjacent
    for (const edge of ordered) {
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
    if (roots.includes(node.id) || node.state === 'retired' || node.run || node.rating) continue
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

// Reserve normal search slots for decisions and unresolved problems even after many runs.
function rootsFor(matches, limit) {
  const selected = []
  let observation = false
  let procedure = false
  for (const { node } of matches) {
    if (inactive.has(node.state)) continue
    if (node.procedure) {
      if (procedure) continue
      procedure = true
    } else if (node.run || node.rating) {
      if (observation) continue
      observation = true
    }
    selected.push(node)
    if (selected.length === limit) break
  }
  return selected
}

function searchExperience(graph, edges, query, kind, limit, { check, describe }) {
  if (kind && !procedures.has(kind)) throw new Error('经验类型可用 recipe、skill 或 fix。')
  const hits = ranked(graph, query)
  const scores = new Map(hits.map(({ node, score }) => [node.id, score]))
  const matches = []
  for (const node of graph.values()) {
    if (!node.procedure || inactive.has(node.state) || (kind && node.kind !== kind)) continue
    let score = scores.get(node.id) ?? 0
    for (const edge of edges.get(node.id)) {
      if (graph.get(edge.to).run && ['verifies', 'evidence', 'consumes'].includes(edge.type)) {
        score = Math.max(score, scores.get(edge.to) ?? 0)
      }
    }
    if (score) matches.push({ score, record: { ...node, ...describe(node) } })
  }
  matches.sort((a, b) => Number(b.record.id === query) - Number(a.record.id === query) || b.score - a.score ||
    Number(b.record.assessment === 'current') - Number(a.record.assessment === 'current'))

  // Surface raw evidence even when nobody has written the first procedure yet.
  const unlinkedPasses = []
  if (!kind) {
    for (const { node } of hits) {
      const { id, rev, run } = node
      if (run?.mode !== 'live' || run.result !== 'passed' || check(node) !== 'recorded') continue
      const linked = edges.get(id).some(edge => ['evidence', 'verifies'].includes(edge.type) && graph.get(edge.to).procedure)
      if (!linked) unlinkedPasses.push({ id, rev, intent: run.intent, at: run.at, target: run.target, executor: run.executor })
      if (unlinkedPasses.length > limit) break
    }
  }
  return { records: matches.slice(0, limit).map(match => match.record), unlinkedPasses: unlinkedPasses.slice(0, limit),
    truncated: matches.length > limit || unlinkedPasses.length > limit }
}

export function search(graph, project, mode, query, { work, depth, limit, kind, context }) {
  const edges = edgesOf(graph)
  if (context !== undefined) validateContext(context)
  const evaluation = assessment(graph, project, edges, context)
  if (mode === 'experience') return searchExperience(graph, edges, query, kind, limit, evaluation)
  const { check, describe } = evaluation
  if (mode !== 'recall') {
    if (!graph.has(query)) throw new Error('没有这个 id，请先 recall 查找。')
    return walk(graph, edges, [query], mode, depth, limit, describe)
  }
  const rankedNodes = ranked(graph, query)
  const matches = rankedNodes.filter(m => m.node.state !== 'rejected')
  const rejected = new Set(rankedNodes.filter(m => m.node.state === 'rejected').map(m => m.node.id))
  const roots = rootsFor(matches, Math.min(4, limit)).map(node => node.id)
  const activities = [...work, ...roots.flatMap(id => graph.get(id).work)]
  const result = walk(graph, edges, roots, mode, depth, limit, describe)
  return { ...result, otherMatches: matches.filter(m => !roots.includes(m.node.id)).slice(0, limit).map(m => m.node.id),
    ...connections(graph, activities, result.records.map(row => row.id), check, limit, rejected) }
}
