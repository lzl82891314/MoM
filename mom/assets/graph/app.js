const narrow = matchMedia('(max-width: 850px)')
const audit = $('audit')
const query = $('query')

function initializeLayers() {
  for (const [key, name] of Object.entries(layers)) {
    const tab = button(name, () => {
      state.layer = key
      refresh({ selectFirst: true })
    })
    tab.dataset.layer = key
    tab.append(el('span', 'total'))
    $('layers').append(tab)
    if (key === 'all') continue
    const group = el('optgroup')
    group.label = name
    const entries = snapshot.nodes.filter(node => node.layer === key)
    const labels = []
    for (const kind of new Set(entries.map(node => node.kind))) {
      group.append(new Option(kinds[kind], kind))
      labels.push(kinds[kind])
    }
    if (!labels.length) continue
    $('kind').append(group)
    const row = el('div', 'layerKey')
    row.dataset.layer = key
    row.append(el('strong', '', name), el('span', '', labels.join('、')))
    $('key').append(row)
  }
}

function markRow() {
  for (const row of audit.querySelectorAll('.record')) {
    row.setAttribute('aria-pressed', row.dataset.id === state.node?.id)
  }
}

function drawAudit(visible) {
  const header = el('div', 'row heading')
  for (const text of ['记忆', '适用性', '关系', '来源', '最新修订']) header.append(el('span', '', text))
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
  if (state.view === 'audit' && visibleGraph().edges.includes(link)) return markRow()
  if (state.view === 'map' && wires.has(link)) return markSelected()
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

function refresh({ selectFirst = false } = {}) {
  const graph = visibleGraph()
  const { visible, edges, ids, counts } = graph
  if ((state.node && !ids.has(state.node.id)) || (state.edge && !edges.includes(state.edge))) closeInspector()
  const isMap = state.view === 'map'
  if (selectFirst && isMap && !narrow.matches && !state.node && !state.edge && visible.length) {
    const weight = node => inactive(node) ? -1 : incident.get(node.id).length * 2 + Number(node.needs.length > 0)
    selectNode(visible.reduce((best, node) => weight(node) > weight(best) ? node : best))
  }
  const allLayers = state.layer === 'all'
  for (const tab of $('layers').children) {
    const key = tab.dataset.layer
    tab.setAttribute('aria-pressed', key === state.layer)
    tab.querySelector('.total').textContent = counts[key]
  }
  for (const option of $('filter').options) {
    const filter = filters[option.value]
    const count = graph.layerNodes.filter(filter.match).length
    option.text = `${filter.label}  ${count}`
  }
  map.hidden = !isMap
  $('mapTools').hidden = !isMap || !visible.length
  audit.hidden = isMap
  $('mapView').setAttribute('aria-pressed', isMap)
  $('auditView').setAttribute('aria-pressed', !isMap)
  $('reset').hidden = allLayers && !state.scope && !query.value &&
    Array.from(document.querySelectorAll('select')).every(item => item.selectedIndex === 0)
  $('scope').hidden = !state.scope
  if (state.scope) {
    $('scope').replaceChildren(el('span', '', state.scope.label), icon('x'))
    $('scope').title = state.scope.label + ' · 退出聚焦'
  }
  $('counts').textContent = `${visible.length} 条记忆 · ${edges.length} 条${allLayers ? '' : '层内'}关系`
  $('empty').hidden = visible.length > 0
  const empty = counts.all ? layers[state.layer] + '中没有匹配的记忆' : '没有匹配的记忆'
  $('empty').querySelector('strong').textContent = nodes.size ? empty : '该时间范围内还没有收录记忆'
  $('clear').hidden = !nodes.size
  if (isMap) drawMap(graph)
  else drawAudit(visible)
}

function clearFilters() {
  state.scope = null
  state.layer = 'all'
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
  for (const key of Object.keys(filters)) $('filter').add(new Option(filters[key].label, key))
  $('kind').add(new Option('全部类型', ''))
  initializeLayers()
  $('topic').add(new Option('全部主题', ''))
  const topics = new Set(snapshot.nodes.map(node => node.topic).filter(Boolean))
  for (const topic of [...topics].sort()) $('topic').add(new Option(topic, topic))
  $('topic').parentElement.hidden = !topics.size
  $('relation').add(new Option('全部关系', ''))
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
  const params = new URLSearchParams(location.hash.slice(1))
  const entry = nodes.get(params.get('focus'))
  if (params.has('audit')) state.view = 'audit'
  if (entry) state.scope = focused(entry, 'direct')
  else if (Object.hasOwn(layers, params.get('layer'))) state.layer = params.get('layer')
  if (entry && !narrow.matches && state.view === 'map') selectNode(entry)
  refresh({ selectFirst: true })
}

initialize()
