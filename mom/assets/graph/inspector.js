const inspector = $('inspector')
let noticeTimer

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text)
    $('notice').textContent = message
    $('notice').hidden = false
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => { $('notice').hidden = true }, 2600)
  } catch {
    window.prompt('复制以下内容', text)
  }
}

function field(parent, label, value) {
  if (!value) return
  const section = el('div', 'field')
  section.append(el('h3', '', label), el('p', '', value))
  parent.append(section)
}

function conditions(parent, node) {
  if (!node.needs.length) return
  const group = el('div', 'field')
  group.append(el('h3', '', node.needs.length > 1 ? '成立前提 · 满足任一组' : '成立前提'))
  node.needs.forEach((ids, index) => {
    const summary = ids.map(id => `${id} @r${node.basis[id]}`).join(' 且 ')
    const row = el('p', 'condition', summary)
    if (node.needs.length > 1) row.prepend(el('b', '', `第 ${index + 1} 组　`))
    group.append(row)
  })
  parent.append(group)
}

const runResults = { passed: '通过', failed: '失败', blocked: '阻塞' }
const feedbackLabels = { confirmed: '明确确认', useful: '有用', wrong: '错误', outdated: '过时' }

function runtimeFacts(parent, { run, procedure, experience, rating }) {
  if (run) {
    field(parent, run.mode === 'live' ? '实机' : '模拟', runResults[run.result] + ' · ' + time(run.at))
    field(parent, '操作目标', run.intent)
    field(parent, '实际产物', [run.target.productVersion, run.target.branch, run.target.commit].filter(Boolean).join(' · '))
    field(parent, '环境', Object.entries(run.environment).map(([k, v]) => k + ' · ' + v).join('\n'))
    field(parent, '前提', run.preconditions.join('\n'))
    field(parent, '预期', run.expected.join('\n'))
    field(parent, '实际', run.observed.join('\n'))
    field(parent, '证据位置', run.artifacts.join('\n'))
  }
  if (procedure || run) {
    const { steps, executor, symptom, inputs } = procedure ?? run
    field(parent, '执行者', executor)
    field(parent, '故障现象', symptom)
    field(parent, '输入', inputs?.join('\n'))
    field(parent, '操作步骤', steps.map((step, i) => (i + 1) + '. ' + step).join('\n'))
  }
  for (const group of experience?.conditions ?? []) {
    const counts = [group.passes.length + ' 条通过记录', group.failures.length + ' 次失败']
    if (group.pair.length) counts.push('有两次独立通过')
    if (group.concerns.length) counts.push('有反对反馈')
    if (group.confirmed.length) counts.push('开发者确认')
    if (!group.consistent) counts.push('预期不一致')
    const environment = Object.entries(group.environment).map(([key, value]) => key + ' · ' + value)
    field(parent, [group.executor, group.target.productVersion, group.target.branch].filter(Boolean).join(' · '),
      [counts.join(' · '), group.target.commit, ...environment, ...group.preconditions].filter(Boolean).join('\n'))
  }
  field(parent, '待核对的反馈', experience?.concerns.join('\n'))
  field(parent, '已修订或已撤回的依据', experience?.outdated.join('\n'))
  if (rating) field(parent, '反馈', feedbackLabels[rating])
}

function facts(parent, node) {
  field(parent, '记忆内容', node.claim)
  runtimeFacts(parent, node)
  field(parent, '判断理由', node.why)
  field(parent, '适用范围', node.scope)
  field(parent, '如何核实', node.check)
  field(parent, '来源 · ' + levels[node.level], node.source)
  field(parent, '生效提交', node.since)
  field(parent, '失效提交', node.until)
  conditions(parent, node)
  if (node.work.length) {
    const tags = el('div', 'tags')
    for (const work of node.work) tags.append(button(work, () => searchWork(work)))
    parent.append(tags)
  }
}

function historyPanel(parent, node, revision) {
  for (const item of [node, ...node.history.slice().reverse()]) {
    const block = el('details', 'revision')
    block.open = item.rev === (revision ?? node.rev)
    const summary = el('summary')
    summary.append(el('b', '', 'r' + item.rev), el('span', '', time(item.recorded)), el('span', '', states[item.state]))
    block.append(summary, el('h4', '', item.title))
    field(block, '修订说明', item.reason ?? '初次收录')
    facts(block, item)
    for (const link of item.links) {
      field(block, `${types[link.type]} · ${link.to} @r${item.basis[link.to]}`, link.why)
    }
    parent.append(block)
    if (revision === item.rev) requestAnimationFrame(() => { parent.scrollTop = block.offsetTop - 10 })
  }
}

function linkName(link) {
  const owner = nodes.get(link.from)
  return link.group && owner.needs.length > 1 ? `需要 · 第 ${link.group} 组` : types[link.type]
}

function relatedRow(node, link, compact) {
  const target = nodes.get(other(link, node.id))
  const row = button('', () => selectEdge(link), 'related')
  row.title = target.title
  const heading = el('span', 'badges')
  const label = kindLabel(target)
  heading.append(label, icon('arrow'))
  let result = feedbackLabels[target.rating]
  if (target.run) result = (target.run.mode === 'live' ? '实机' : '模拟') + runResults[target.run.result]
  if (result) label.append(' · ' + result)
  row.append(heading, el('strong', '', target.title))
  if (!compact) {
    const direction = link.from === node.id ? `本条 → ${linkName(link)}` : `${linkName(link)} → 本条`
    row.append(el('span', 'linkLabel', direction), el('span', 'why', link.why))
  }
  if (link.changed) row.append(el('span', 'warning', '引用对象已有新版'))
  if (inactive(target)) row.append(el('span', 'muted', states[target.state]))
  return row
}

function relationsPanel(parent, node, crossOnly = false) {
  // Resolve links against the complete snapshot even when the canvas shows one layer.
  const edges = incident.get(node.id).filter(link => !crossOnly || nodes.get(other(link, node.id)).layer !== node.layer)
  edges.sort((a, b) => Number(b.changed) - Number(a.changed))
  if (crossOnly) {
    if (!edges.length) return
    const group = el('div', 'crossLinks')
    parent.append(el('h3', '', '跨层关联 · ' + edges.length), group)
    for (const link of edges) group.append(relatedRow(node, link, true))
    return
  }
  if (!edges.length) parent.append(el('p', 'muted', '这条记忆还没有记录任何关系。'))
  for (const link of edges) parent.append(relatedRow(node, link, false))
  conditions(parent, node)
}

function buildNode(node, revision) {
  const header = el('div', 'intro')
  const badges = el('div', 'badges')
  badges.append(kindLabel(node), statusLabel(node), closeButton())
  const identity = button(`${node.id} @r${node.rev}`, () => copy(node.id, '已复制记忆 ID'), 'identity')
  identity.title = '复制记忆 ID'
  identity.append(icon('copy'))
  header.append(badges, el('h2', '', node.title), identity)
  const tabs = el('div', 'tabs')
  const views = { details: '详情', links: `关系 ${incident.get(node.id).length}`, history: `修订 ${node.history.length + 1}` }
  for (const [key, label] of Object.entries(views)) {
    const tab = button(label, () => selectNode(node, key))
    tab.setAttribute('aria-pressed', key === state.tab)
    tabs.append(tab)
  }
  const body = el('div', 'scroll')
  if (state.tab === 'history') historyPanel(body, node, revision)
  else if (state.tab === 'links') relationsPanel(body, node)
  else {
    if (node.flags.length) {
      const warning = el('div', 'warning', node.flags.join(' · '))
      if (node.hasUpdatedReference) warning.append(button('查看关系', () => selectNode(node, 'links'), 'text'))
      body.append(warning)
    }
    relationsPanel(body, node, true)
    facts(body, node)
    field(body, '最新收录 · ' + states[node.state], time(node.recorded))
    field(body, '修订说明', node.reason)
  }
  inspector.append(header, tabs, body)
}

function endpoint(node, caption) {
  const item = button('', () => jumpTo(node), 'related endpoint')
  const badges = el('div', 'badges')
  badges.append(kindLabel(node), el('span', 'muted', caption + ' · r' + node.rev), icon('arrow'))
  item.append(badges, el('strong', '', node.title), el('span', 'mono', node.id))
  return item
}

function buildRelation(link) {
  const source = nodes.get(link.from)
  const target = nodes.get(link.to)
  const header = el('div', 'intro badges')
  header.append(icon('graph'), el('strong', '', '关系详情'), closeButton())
  const body = el('div', 'scroll')
  const connector = el('div', 'connector', linkName(link))
  connector.prepend(icon('arrow'))
  body.append(endpoint(source, '记录方'), connector, endpoint(target, '引用对象'))
  if (tentative(link)) body.append(el('div', 'warning', '这条关系包含推断，仍需核实。'))
  const basis = source.basis[target.id]
  if (link.changed) {
    body.append(el('div', 'warning', `引用时为 r${basis}，当前为 r${target.rev}，需核对本条关系。`))
    body.append(button(`查看引用时的 r${basis}`, () => jumpTo(target, basis), 'text'))
  }
  field(body, '关系依据', link.why)
  if (link.group) conditions(body, source)
  field(body, '记录方的判断理由', source.why)
  field(body, '如何核实', source.check)
  field(body, '来源 · ' + levels[source.level], source.source)
  field(body, '引用的修订', `${target.id} @r${basis}`)
  inspector.append(header, body)
}

function closeButton() {
  const close = button('', closeInspector, 'close', 'x')
  close.title = '关闭详情'
  close.setAttribute('aria-label', close.title)
  return close
}

function correction() {
  const link = state.edge
  const node = state.node ?? nodes.get(link.from)
  let subject = `${node.id} @r${node.rev}`
  if (link) subject += ` → ${linkName(link)} → ${link.to} @r${node.basis[link.to]}`
  const prompt = `$mom 请在 ${snapshot.name} 核对记忆「${subject}」。先读最新修订，核对适用范围和下游影响，按我的反馈修正。我的反馈是：`
  copy(prompt, '已复制纠正请求，粘贴到 Codex 后补充反馈')
}

function drawInspector(revision) {
  inspector.replaceChildren()
  inspector.hidden = !state.node && !state.edge
  if (inspector.hidden) return
  const actions = el('div', 'actions')
  if (state.node) {
    buildNode(state.node, revision)
    if (incident.get(state.node.id).length) {
      const modes = el('div', 'modes')
      for (const [mode, label] of Object.entries(scopes)) {
        modes.append(button(label, () => focusOn(state.node, mode)))
      }
      actions.append(modes)
    }
  } else buildRelation(state.edge)
  actions.append(button('复制纠正请求', correction, 'correct', 'copy'))
  inspector.append(actions)
}
