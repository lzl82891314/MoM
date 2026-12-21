const cardWidth = 230
const cardHeight = 114
const columnGap = 116
const rowGap = 78

// Each connected component occupies its own rectangle. Place high-degree nodes first,
// and keep isolated memories in the same packing pass as connected ones.
function arrange(visible, edges, aspect) {
  if (visible.length > 10 && edges.length) return network(visible, edges, aspect)
  const neighbours = new Map(visible.map(node => [node.id, new Set()]))
  for (const link of edges) {
    neighbours.get(link.from).add(link.to)
    neighbours.get(link.to).add(link.from)
  }
  const ranked = [...visible].sort((a, b) =>
    neighbours.get(b.id).size - neighbours.get(a.id).size || b.needs.length - a.needs.length)
  const center = ranked[0]?.id
  if (ranked.length >= 4 && ranked.length <= 9 && neighbours.get(center).size === ranked.length - 1) {
    return aroundCenter(center, neighbours, ranked)
  }
  const width = Math.max(3, Math.ceil(Math.sqrt(visible.length * aspect * (cardHeight + rowGap) / (cardWidth + columnGap))))
  const height = Math.max(2, Math.ceil(visible.length / width))
  const visited = new Set()
  const groups = []
  for (const root of ranked) {
    if (visited.has(root.id)) continue
    let layer = [root.id]
    visited.add(root.id)
    const columns = []
    while (layer.length) {
      for (let i = 0; i < layer.length; i += height) columns.push(layer.slice(i, i + height))
      const next = []
      for (const id of layer) {
        for (const neighbour of neighbours.get(id)) {
          if (visited.has(neighbour)) continue
          visited.add(neighbour)
          next.push(neighbour)
        }
      }
      layer = next.sort((a, b) => neighbours.get(b).size - neighbours.get(a).size)
    }
    for (let start = 0; start < columns.length; start += width) {
      const slice = columns.slice(start, start + width)
      if ((start / width) % 2) slice.reverse()
      groups.push({ columns: slice, height: Math.max(...slice.map(column => column.length)) })
    }
  }
  const positions = new Map()
  let left = 0
  let top = 0
  let rowHeight = 0
  for (const group of groups) {
    if (left + group.columns.length > width) {
      top += rowHeight
      left = 0
      rowHeight = 0
    }
    for (const column of group.columns) {
      const y = top + (group.height - column.length) / 2
      column.forEach((id, index) => positions.set(id, {
        x: left * (cardWidth + columnGap), y: (y + index) * (cardHeight + rowGap),
      }))
      left++
    }
    rowHeight = Math.max(rowHeight, group.height)
  }
  return positions
}

// Put a focal memory between its neighbours and keep linked siblings together.
function aroundCenter(center, neighbours, ranked) {
  const positions = new Map([[center, { x: 0, y: 0 }]])
  const remaining = new Set(ranked.slice(1).map(node => node.id))
  const right = Math.min(3, Math.ceil(remaining.size / 2))
  const left = Math.min(3, remaining.size - right)
  const dx = columnGap + cardWidth
  const dy = rowGap + cardHeight
  for (const [x, count] of [[dx, right], [-dx, left]]) {
    let previous
    for (let index = 0; index < count; index++) {
      const adjacent = [...remaining].find(id => neighbours.get(id).has(previous))
      const id = adjacent ?? remaining.values().next().value
      positions.set(id, { x, y: (index - (count - 1) / 2) * dy })
      remaining.delete(id)
      previous = id
    }
  }
  Array.from(remaining).forEach((id, i) => positions.set(id, { x: 0, y: i === 0 ? dy : -dy }))
  return positions
}

// A deterministic spring layout keeps dense neighbourhoods close. Limit repulsion
// to nearby cells so an overview does not require every possible pair of records.
function network(visible, edges, aspect) {
  const points = new Map()
  visible.forEach((node, index) => {
    const angle = index * 2.39996
    const radius = Math.sqrt(index)
    points.set(node.id, { x: radius * Math.cos(angle), y: radius * Math.sin(angle) })
  })
  const pairs = edges.map(edge => [points.get(edge.from), points.get(edge.to)])
  const iterations = visible.length > 800 ? 52 : 135
  for (let step = 0; step < iterations; step++) {
    const cells = new Map()
    for (const point of points.values()) {
      point.dx = -point.x * 0.014
      point.dy = -point.y * 0.014
      const col = Math.floor(point.x / 3)
      const row = Math.floor(point.y / 3)
      for (let x = col - 1; x <= col + 1; x++) {
        for (let y = row - 1; y <= row + 1; y++) {
          const nearby = cells.get(x + ',' + y)
          if (!nearby) continue
          for (const other of nearby) {
            const distance = Math.hypot(point.x - other.x, point.y - other.y)
            if (distance > 3) continue
            const force = Math.max(0, 1.2 - distance) + 0.18 / Math.max(0.2, distance * distance)
            movePair(point, other, -force / Math.max(distance, 0.01))
          }
        }
      }
      const key = col + ',' + row
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key).push(point)
    }
    for (const [from, to] of pairs) movePair(from, to, 0.08)
    const max = 0.55 * (1 - step / iterations)
    for (const point of points.values()) {
      const speed = Math.hypot(point.dx, point.dy)
      const weight = Math.min(1, max / (speed || 1))
      point.x += point.dx * weight
      point.y += point.dy * weight
    }
  }
  const spacing = Math.max(0.85, Math.min(2.3, aspect))
  for (const point of points.values()) {
    point.x *= Math.max(340, 230 * spacing)
    point.y *= Math.max(220, 340 / spacing)
  }
  return points
}

function movePair(a, b, force) {
  const dx = (b.x - a.x) * force
  const dy = (b.y - a.y) * force
  a.dx += dx
  a.dy += dy
  b.dx -= dx
  b.dy -= dy
}

// Anchor curves at the card boundaries. Parallel and reciprocal links have separate labels.
function curve(a, b, lane) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const horizontal = Math.abs(dx) > cardWidth + 25 || Math.abs(dy) < cardHeight + 10
  const sx = horizontal ? Math.sign(dx || 1) * (cardWidth / 2 + 3) : Math.max(-64, Math.min(64, dx / 5))
  const sy = horizontal ? Math.max(-30, Math.min(30, dy / 5)) : Math.sign(dy) * (cardHeight / 2 + 3)
  const x1 = a.x + sx
  const y1 = a.y + sy
  const x2 = b.x - sx
  const y2 = b.y - sy
  const midX = (x1 + x2) / 2
  const midY = (y1 + y2) / 2
  const offset = lane * (horizontal ? 38 : 82)
  const controls = horizontal
    ? `${midX} ${y1 + offset}, ${midX} ${y2 + offset}`
    : `${x1 + offset} ${midY}, ${x2 + offset} ${midY}`
  return {
    d: `M${x1} ${y1} C${controls}, ${x2} ${y2}`,
    x: midX + (horizontal ? 0 : offset * 0.75), y: midY + (horizontal ? offset * 0.75 : 0),
  }
}
