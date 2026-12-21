const narrow = matchMedia('(max-width: 850px)')
const audit = $('audit')
const query = $('query')

function markRow() {
  for (const row of audit.querySelectorAll('.record')) {
    row.setAttribute('aria-pressed', row.dataset.id === state.node?.id)
  }
}

function drawAudit(visible) {
  const header = el('div', 'row heading')
  for (const text of ['认知', '适用性', '关系', '来源', '最新修订']) header.append(el('span', '', text))
  audit.replaceChildren(header)
  const ordered = visible.slice().sort((a, b) =>
    Number(filters.review.match(b)) - Number(filters.review.match(a)) || b.recorded.localeCompare(a.recorded))
  for (const node of ordered) {
    const row = button('', () => selectNode(node), 'row record')
    row.dataset.id = node.id
    const title = el('span', 'recordTitle')
    title.append(kindLabel(node), el('strong', '', node.title))
    const details = el('span')
    details.append(statusLabel(node))
    const flags = node.flags.filter(flag => flag !== assessments[node.assessment])
    if (flags.length) details.append(el('small', 'alert', flags.join(' · ')))
    const count = incident.get(node.id).length
    const date = el('span', 'date', 'r' + node.rev)
    date.append(el('small', '', time(node.recorded).slice(0, 10)))
    row.append(title, details, el('span', '', count || '未连接'), el('span', 'evidence', levels[node.level]), date)
    audit.append(row)
  }
  markRow()
}

function selectNode(node, tab = 'details', revision) {
  state.node = node
  state.edge = null
  state.tab = tab
  drawInspector(revision)
  if (state.view === 'map') markSelected()
  else markRow()
}

function selectEdge(link) {
  state.node = null
  state.edge = link
  drawInspector()
  if (state.view === 'audit') return markRow()
  if (wires.has(link)) return markSelected()
  clearFilters()
  state.scope = { ids: new Set([link.from, link.to]), label: `关系 · ${linkName(link)}` }
  refresh()
}

function closeInspector() {
  state.node = null
  state.edge = null
  drawInspector()
  markSelected()
  markRow()
}

function refresh() {
  const graph = visibleGraph()
  const { visible, edges, ids } = graph
  if ((state.node && !ids.has(state.node.id)) || (state.edge && !edges.includes(state.edge))) closeInspector()
  const isMap = state.view === 'map'
  map.hidden = !isMap
  $('mapTools').hidden = !isMap || !visible.length
  audit.hidden = isMap
  $('mapView').setAttribute('aria-pressed', isMap)
  $('auditView').setAttribute('aria-pressed', !isMap)
  $('reset').hidden = !state.scope && !query.value && Array.from(document.querySelectorAll('select')).every(item => item.selectedIndex === 0)
  $('scope').hidden = !state.scope
  if (state.scope) {
    $('scope').replaceChildren(el('span', '', state.scope.label), icon('x'))
    $('scope').title = state.scope.label + ' · 退出聚焦'
  }
  $('counts').textContent = `${visible.length} 条认知 · ${edges.length} 条关系`
  $('empty').hidden = visible.length > 0
  $('empty').querySelector('strong').textContent = nodes.size ? '没有匹配的认知' : '该时间范围内还没有收录记忆'
  $('clear').hidden = !nodes.size
  if (isMap) drawMap(graph)
  else drawAudit(visible)
}

function clearFilters() {
  state.scope = null
  query.value = ''
  for (const select of document.querySelectorAll('select')) select.selectedIndex = 0
}

function focusOn(node, mode) {
  clearFilters()
  state.scope = focused(node, mode)
  state.view = 'map'
  if (narrow.matches) closeInspector()
  refresh()
}

function jumpTo(node, revision) {
  if (!visibleGraph().ids.has(node.id)) clearFilters()
  selectNode(node, revision ? 'history' : 'details', revision)
  refresh()
}

function searchWork(work) {
  clearFilters()
  query.value = work
  if (narrow.matches) closeInspector()
  refresh()
}

function changeView(view) {
  if (state.view === view) return
  state.view = view
  if (narrow.matches) closeInspector()
  refresh()
}

function initialize() {
  document.title = `${snapshot.name} · MoM 记忆图谱`
  $('project').textContent = snapshot.name
  if (snapshot.head) {
    $('branch').append(icon('branch'), el('span', '', snapshot.branch || 'HEAD'), el('code', '', snapshot.head.slice(0, 9)))
    $('branch').title = `${snapshot.branch} · ${snapshot.head}`
  }
  const stamp = snapshot.at ? '历史快照 · 截至 ' + time(snapshot.at) : '生成于 ' + time(snapshot.created)
  $('stamp').append(icon('time'), stamp)
  $('version').textContent = `记忆版本 ${snapshot.generation} · MoM ${snapshot.version}`
  for (const [key, filter] of Object.entries(filters)) {
    const count = snapshot.nodes.filter(filter.match).length
    $('filter').add(new Option(`${filter.label}  ${count}`, key))
  }
  $('kind').add(new Option('全部类型', ''))
  $('topic').add(new Option('全部主题', ''))
  const topics = new Set(snapshot.nodes.map(node => node.topic).filter(Boolean))
  for (const topic of [...topics].sort()) $('topic').add(new Option(topic, topic))
  $('topic').parentElement.hidden = !topics.size
  $('relation').add(new Option('全部关系', ''))
  for (const key of new Set(snapshot.nodes.map(node => node.kind))) {
    $('kind').add(new Option(kinds[key], key))
    $('key').append(el('span', 'kind ' + key, kinds[key]))
  }
  for (const key of new Set(links.map(edge => edge.type))) $('relation').add(new Option(types[key], key))
  for (const select of document.querySelectorAll('select')) select.onchange = refresh
  $('mapView').onclick = () => changeView('map')
  $('auditView').onclick = () => changeView('audit')
  $('reset').onclick = $('clear').onclick = () => {
    clearFilters()
    refresh()
  }
  $('scope').onclick = () => {
    state.scope = null
    refresh()
  }
  query.oninput = refresh
  document.addEventListener('keydown', event => {
    if (event.key === '/' && event.target !== query) {
      event.preventDefault()
      query.select()
    }
    if (event.key === 'Escape' && event.target !== query) {
      if (document.querySelector('.legend').open) document.querySelector('.legend').open = false
      else closeInspector()
    }
  })
  const byActivity = node => (inactive(node) ? -1 : incident.get(node.id).length * 2 + Number(node.needs.length > 0))
  const first = snapshot.nodes.reduce((best, node) => {
    if (!best || byActivity(node) > byActivity(best)) return node
    return best
  }, null)
  const params = new URLSearchParams(location.hash.slice(1))
  const entry = nodes.get(params.get('focus'))
  if (params.has('audit')) state.view = 'audit'
  if (entry) state.scope = focused(entry, 'direct')
  if (first && !narrow.matches && state.view === 'map') selectNode(entry ?? first)
  refresh()
}

initialize()
