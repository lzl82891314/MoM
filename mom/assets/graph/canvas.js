const map = $('map')
const world = $('world')
const camera = { x: 0, y: 0, zoom: 1 }
const cards = new Map()
const wires = new Map()
let positions = new Map()
let drag = null
let overview = false
let drawnZoom = 0

function transform() {
  const { x, y, zoom } = camera
  world.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`
  if (drawnZoom !== zoom) {
    const previous = overview
    overview = zoom < 0.58
    $('hint').hidden = !overview
    world.classList.toggle('overview', overview)
    world.style.setProperty('--inverse', 1 / zoom)
    if (overview || previous) {
      for (const link of wires.keys()) placeWire(link)
    }
    if (overview) labelOverview()
    drawnZoom = zoom
  }
  $('scale').textContent = Math.round(zoom * 100) + '%'
}

// Keep text at reading size, giving the selected node and well-connected nodes priority.
function labelOverview() {
  const points = []
  for (const [id, point] of positions) {
    const degree = incident.get(id).length
    const priority = state.node?.id === id ? Infinity : degree
    points.push({ id, x: point.x * camera.zoom, y: point.y * camera.zoom, priority })
    cards.get(id).classList.remove('labelled', 'above')
  }
  const labels = []
  points.sort((a, b) => b.priority - a.priority)
  for (const point of points.slice(0, 250)) {
    if (labels.length >= 45) break
    for (const offset of [26, -26]) {
      const x = point.x
      const y = point.y + offset
      if (labels.some(p => Math.abs(p.x - x) < 155 && Math.abs(p.y - y) < 28)) continue
      if (points.some(p => p !== point && Math.abs(p.x - x) < 85 && Math.abs(p.y - y) < 22)) continue
      const card = cards.get(point.id)
      card.classList.add('labelled')
      card.classList.toggle('above', offset < 0)
      labels.push({ x, y })
      break
    }
  }
}

function fit() {
  if (map.hidden || !positions.size) return
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { x, y } of positions.values()) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  const width = map.clientWidth
  const height = map.clientHeight
  const margin = positions.size > 10 ? 130 : 74
  const zoom = Math.min(1.12, Math.max(100, width - margin) / (right - left + cardWidth),
    Math.max(100, height - 118) / (bottom - top + cardHeight))
  camera.x = (width - (left + right) * zoom) / 2
  camera.y = (height - (top + bottom) * zoom) / 2 - (state.scope ? 0 : 14)
  camera.zoom = zoom
  transform()
}

function zoomTo(value, x = map.clientWidth / 2, y = map.clientHeight / 2) {
  const zoom = Math.max(0.01, Math.min(3, value))
  camera.x = x - (x - camera.x) * zoom / camera.zoom
  camera.y = y - (y - camera.y) * zoom / camera.zoom
  camera.zoom = zoom
  transform()
}

function drawCard(node) {
  const card = button('', () => selectNode(node), 'node')
  card.dataset.id = node.id
  card.dataset.layer = node.layer
  card.title = kindName(node) + ' · ' + node.title
  card.setAttribute('aria-label', card.title + ' · ' + assessments[node.assessment])
  card.classList.toggle('archived', inactive(node))
  card.classList.toggle('flagged', filters.review.match(node))
  card.style.setProperty('--diameter', diameter(node.id) + 'px')
  card.style.width = cardWidth + 'px'
  card.style.height = cardHeight + 'px'
  const badge = el('div', 'badges')
  badge.append(kindLabel(node), statusLabel(node))
  card.append(badge, el('strong', '', node.title))
  card.addEventListener('dblclick', () => focusOn(node, 'direct'))
  card.addEventListener('pointerenter', () => {
    for (const link of incident.get(node.id)) {
      wires.get(link)?.group.classList.add('hover')
      cards.get(other(link, node.id))?.classList.add('neighbour')
    }
  })
  card.addEventListener('pointerleave', () => {
    for (const link of incident.get(node.id)) {
      wires.get(link)?.group.classList.remove('hover')
      cards.get(other(link, node.id))?.classList.remove('neighbour')
    }
  })
  cards.set(node.id, card)
  $('cards').append(card)
}

function diameter(id) {
  const density = Math.min(1, Math.max(0.5, Math.sqrt(180 / Math.max(1, positions.size))))
  return Math.round((12 + Math.min(18, Math.sqrt(incident.get(id).length) * 5)) * density)
}

function drawWire(link) {
  const group = svg('g', { class: 'wire', role: 'button', tabindex: '0' })
  group.classList.toggle('dashed', tentative(link))
  group.classList.toggle('changed', link.changed)
  group.classList.toggle('conflict', link.type === 'conflicts')
  const path = svg('path', { class: 'stroke', 'marker-end': 'url(#arrow)' })
  const hit = svg('path', { class: 'hit' })
  const badge = svg('g')
  const text = svg('text', { 'text-anchor': 'middle', y: 4 })
  text.textContent = types[link.type]
  const title = svg('title')
  title.textContent = `${nodes.get(link.from).title} → ${types[link.type]} → ${nodes.get(link.to).title} · ${link.why}`
  badge.append(svg('rect', { x: -24, y: -12, width: 48, height: 24, rx: 7 }), text)
  group.append(title, hit, path, badge)
  group.addEventListener('click', () => selectEdge(link))
  group.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      selectEdge(link)
    }
  })
  $('wires').append(group)
  const wire = { group, path, hit, badge, lane: 0 }
  wires.set(link, wire)
  return wire
}

function placeWire(link) {
  const wire = wires.get(link)
  if (!wire) return
  const a = positions.get(link.from)
  const b = positions.get(link.to)
  const { d, x, y } = overview ? compactLine(a, b, link, wire.lane) : curve(a, b, wire.lane)
  wire.path.setAttribute('d', d)
  wire.hit.setAttribute('d', d)
  wire.badge.setAttribute('transform', `translate(${x},${y}) scale(${overview ? 1 / camera.zoom : 1})`)
}

function compactLine(a, b, link, lane) {
  const length = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
  const radius = diameter(link.to) / (2 * camera.zoom)
  const endX = b.x + (a.x - b.x) * radius / length
  const endY = b.y + (a.y - b.y) * radius / length
  const x = (a.x + b.x) / 2
  const y = (a.y + b.y) / 2 + lane * 24 / camera.zoom
  return { x, y, d: `M${a.x} ${a.y} Q${x} ${y} ${endX} ${endY}` }
}

function placeCard(point, id) {
  const style = cards.get(id).style
  style.left = point.x + 'px'
  style.top = point.y + 'px'
}

function markSelected() {
  for (const [id, card] of cards) {
    card.setAttribute('aria-pressed', id === state.node?.id)
    card.classList.toggle('endpoint', state.edge?.from === id || state.edge?.to === id)
  }
  for (const [link, wire] of wires) {
    const active = state.edge === link || (state.node && (state.node.id === link.from || state.node.id === link.to))
    wire.group.classList.toggle('selected', Boolean(active))
  }
  if (overview) labelOverview()
}

function drawMap({ visible, edges }) {
  cards.clear()
  wires.clear()
  $('cards').replaceChildren()
  $('wires').replaceChildren()
  positions = arrange(visible, edges, map.clientWidth / Math.max(1, map.clientHeight))
  const parallel = new Map()
  for (const link of edges) {
    const key = [link.from, link.to].sort().join('|')
    if (!parallel.has(key)) parallel.set(key, [])
    parallel.get(key).push(drawWire(link))
  }
  for (const group of parallel.values()) group.forEach((wire, i) => { wire.lane = i - (group.length - 1) / 2 })
  visible.forEach(drawCard)
  positions.forEach(placeCard)
  drawnZoom = 0
  fit()
  if (!overview) edges.forEach(placeWire)
  markSelected()
}

map.addEventListener('wheel', event => {
  event.preventDefault()
  const rect = map.getBoundingClientRect()
  const factor = event.deltaMode ? 0.055 : 0.0016
  zoomTo(camera.zoom * Math.exp(-event.deltaY * factor), event.clientX - rect.left, event.clientY - rect.top)
}, { passive: false })

map.addEventListener('pointerdown', event => {
  if (event.button !== 0 || drag) return
  const id = event.target.closest('.node')?.dataset.id
  const origin = id ? positions.get(id) : camera
  drag = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, origin: { ...origin }, moved: false }
})
map.addEventListener('pointermove', event => {
  if (drag?.pointer !== event.pointerId) return
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 4) return
  if (!drag.moved) {
    map.setPointerCapture(event.pointerId)
    map.classList.add('moving')
    drag.moved = true
  }
  if (drag.id) {
    const point = { x: drag.origin.x + dx / camera.zoom, y: drag.origin.y + dy / camera.zoom }
    positions.set(drag.id, point)
    placeCard(point, drag.id)
    incident.get(drag.id).forEach(placeWire)
  } else {
    camera.x = drag.origin.x + dx
    camera.y = drag.origin.y + dy
    transform()
  }
})
function endDrag(event) {
  if (drag?.pointer !== event.pointerId) return
  if (drag.moved && drag.id && overview) labelOverview()
  map.classList.remove('moving')
  drag = null
}
window.addEventListener('pointerup', endDrag)
window.addEventListener('pointercancel', endDrag)
window.addEventListener('blur', () => {
  drag = null
  map.classList.remove('moving')
})
$('plus').onclick = () => zoomTo(camera.zoom * 1.25)
$('minus').onclick = () => zoomTo(camera.zoom / 1.25)
$('scale').onclick = () => zoomTo(1)
$('fit').onclick = fit
$('arrange').onclick = () => drawMap(visibleGraph())
new ResizeObserver(fit).observe(map)
