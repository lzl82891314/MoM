const $ = id => document.getElementById(id)
const snapshot = JSON.parse($('snapshot').textContent)
const nodes = new Map(snapshot.nodes.map(node => [node.id, node]))
const links = snapshot.links
const layers = { all: '全部记忆', knowledge: '认知层', experience: '经验层', evidence: '运行证据' }
const kinds = {
  principle: '原则', policy: '策略', workflow: '业务流程', problem: '问题', capability: '系统能力',
  decision: '决策', hypothesis: '假设', case: '案例', artifact: '产物', preference: '偏好', lesson: '经验教训',
  run: '运行记录', recipe: '操作流程', skill: '执行能力', fix: '修复经验', feedback: '反馈',
}
const levels = { user: '开发者说明', observed: '直接证据', reported: '转述', inferred: '推断' }
const states = { active: '生效', open: '开放', review: '待审阅', rejected: '已否定', retired: '已停用' }
const assessments = {
  current: '适用', review: '待核实', conflict: '有冲突', 'check-version': '核对版本',
  'check-premises': '核对前提', rejected: '已否定', retired: '已停用', cycle: '循环引用',
  candidate: '候选', 'check-runtime': '核对环境', recorded: '已记录',
}
const types = {
  needs: '需要', depends: '依赖', provides: '提供', consumes: '使用', produces: '生成',
  derived: '源自', supports: '支持', conflicts: '冲突', exception: '例外', candidate: '候选',
  constrains: '约束', alternative: '替代', related: '相关',
  verifies: '验证', rates: '评价', evidence: '取证于',
}
const scopes = { direct: '直接关联', trace: '追溯依据', impact: '影响范围' }
const incident = new Map(snapshot.nodes.map(node => [node.id, []]))
for (const link of links) {
  incident.get(link.from).push(link)
  incident.get(link.to).push(link)
}

function other(link, id) {
  return link.from === id ? link.to : link.from
}

function inactive(node) {
  return node.state === 'retired' || node.state === 'rejected'
}

function tentative(link) {
  const owner = nodes.get(link.from)
  return link.type === 'candidate' || owner.level === 'inferred' || owner.kind === 'hypothesis'
}

function inspect(node) {
  const related = incident.get(node.id)
  const flags = []
  if (!inactive(node) && !['current', 'recorded'].includes(node.assessment)) flags.push(assessments[node.assessment])
  if (node.hasUpdatedReference) flags.push('引用已更新')
  if (related.some(link => link.from === node.id && link.type === 'candidate')) flags.push('候选关系')
  return flags
}

for (const node of nodes.values()) {
  node.hasUpdatedReference = incident.get(node.id).some(link => link.from === node.id && link.changed)
  node.flags = inspect(node)
  node.topic = node.id.includes('/') ? node.id.split('/')[0] : ''
  node.keywords = [node.id, node.title, node.claim, node.why, node.scope, node.source, node.check,
    JSON.stringify(node.run), JSON.stringify(node.procedure), node.rating,
    node.reason, ...node.work, levels[node.level], layers[node.layer], kinds[node.kind], ...incident.get(node.id).map(edge => edge.why),
  ].join(' ').toLowerCase()
}
const filters = {
  all: { label: '全部状态', match: () => true },
  review: { label: '待核对', match: node => !inactive(node) && node.flags.length > 0 },
  conflict: { label: '有冲突', match: node => node.assessment === 'conflict' },
  updated: { label: '引用已更新', match: node => node.hasUpdatedReference },
  isolated: { label: '未连接', match: node => incident.get(node.id).length === 0 },
  archived: { label: '已停用或否定', match: inactive },
  failures: { label: '实机失败', match: node => node.run?.mode === 'live' && node.run.result === 'failed' },
}
const state = { view: 'map', layer: 'all', node: null, edge: null, tab: 'details', scope: null }

function focused(node, mode) {
  const ids = new Set([node.id])
  if (mode === 'direct') {
    for (const link of incident.get(node.id)) ids.add(other(link, node.id))
  } else {
    // Set iteration visits newly added entries once, even when the graph has cycles.
    for (const id of ids) {
      for (const target of nodes.get(id)[mode]) ids.add(target)
    }
  }
  return { ids, label: `${scopes[mode]} · ${node.title}` }
}

function visibleGraph() {
  const query = $('query').value.trim().toLowerCase().split(/\s+/)
  const kind = $('kind').value
  const topic = $('topic').value
  const relation = $('relation').value
  const filter = filters[$('filter').value]
  const matches = snapshot.nodes.filter(node =>
    (!state.scope || state.scope.ids.has(node.id)) &&
    (!topic || node.topic === topic) && (!kind || node.kind === kind) &&
    (!relation || incident.get(node.id).some(edge => edge.type === relation)) &&
    query.every(term => node.keywords.includes(term)))
  // Each facet counts the results of the other filters, including the focused scope.
  const counts = Object.fromEntries(Object.keys(layers).map(key => [key, 0]))
  const layerNodes = []
  const visible = []
  for (const node of matches) {
    const inLayer = state.layer === 'all' || node.layer === state.layer
    if (inLayer) layerNodes.push(node)
    if (!filter.match(node)) continue
    counts.all++
    counts[node.layer]++
    if (inLayer) visible.push(node)
  }
  const ids = new Set(visible.map(node => node.id))
  const edges = links.filter(edge => ids.has(edge.from) && ids.has(edge.to) && (!relation || edge.type === relation))
  return { visible, edges, ids, counts, layerNodes }
}

function el(tag, name, text) {
  const element = document.createElement(tag)
  if (name) element.className = name
  if (text !== undefined) element.textContent = text
  return element
}

function svg(tag, attributes = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  return element
}

function icon(name) {
  const element = svg('svg', { class: 'icon', 'aria-hidden': 'true' })
  element.append(svg('use', { href: '#i-' + name }))
  return element
}

function button(label, click, name, symbol) {
  const element = el('button', name, label)
  if (symbol) element.prepend(icon(symbol))
  element.addEventListener('click', click)
  return element
}

function kindName(node) {
  return layers[node.layer] + ' · ' + kinds[node.kind]
}

function kindLabel(node) {
  const icons = { policy: 'principle', preference: 'list', lesson: 'hypothesis',
    recipe: 'workflow', run: 'time', skill: 'capability', fix: 'problem', feedback: 'case' }
  const label = el('span', 'kind', kindName(node))
  label.dataset.layer = node.layer
  label.prepend(icon(icons[node.kind] ?? node.kind))
  return label
}

function statusLabel(node) {
  const status = el('span', 'status ' + node.assessment, assessments[node.assessment])
  status.title = `记录状态 · ${states[node.state]}。适用性按生成图谱时的工作区和已知前提判断。`
  return status
}

function time(value) {
  return new Date(value).toLocaleString('sv-SE', { hour12: false })
}
