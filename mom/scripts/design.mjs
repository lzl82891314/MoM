// Keep the human-readable decisions and scenarios in one versioned source.
function section(text, title) {
  return text.split(/^## /m).find(block => block.startsWith(title + '\n')) ?? ''
}

function table(block, columns) {
  const rows = block.split('\n').filter(line => line.startsWith('|')).slice(2)
  return rows.map(line => {
    const fields = line.split('|').slice(1, -1).map(field => field.trim())
    if (fields.length !== columns || fields.some(field => !field)) throw new Error(`表格缺项：${line}`)
    return fields
  })
}

function ids(decisions, scenarios, entries) {
  const result = []
  for (const [prefix, list] of [['D', decisions], ['S', scenarios]]) {
    for (const id of list.split(/\s+/)) {
      if (!id.startsWith(prefix) || !entries.has(id)) throw new Error(`请核对编号 ${id}`)
      result.push(id)
    }
  }
  return result
}

export function design(text, previous = false) {
  const source = text.replaceAll('\r\n', '\n')
  const entries = new Map()
  function add(id, body) {
    if (!/^[DS][1-9]\d*$/.test(id) || !body || entries.has(id)) throw new Error(`编号缺失或重复：${id}`)
    entries.set(id, body)
  }
  for (const [decision, reason, reconsider] of table(section(source, '为什么保留这些选择'), 3)) {
    const [id, ...title] = decision.split(' ')
    if (!id.startsWith('D') || !title.length) throw new Error(`决定格式错误：${decision}`)
    add(id, `${title.join(' ')}。${reason}。重议条件：${reconsider}`)
  }
  const scenarios = section(source, '升级时要保住的场景')
  for (const line of scenarios.split('\n')) {
    // Releases through 0.4 used a numbered list for the same scenarios.
    const match = line.match(/^- S(\d+) (.+)$/) || (previous && line.match(/^(\d+)\. (.+)$/))
    if (match) add('S' + match[1], match[2])
  }
  const rules = table(section(source, '审查范围'), 4).map(([terms, files, decisions, scenarios]) => ({
    terms: terms.toLowerCase().split(/\s+/), files: files.split(/\s+/), ids: ids(decisions, scenarios, entries),
  }))
  if (!entries.has('D1') || !entries.has('S1') || (!previous && !rules.length)) {
    throw new Error('docs/design.md 缺少决定、场景或审查范围。')
  }
  const replacements = new Map()
  for (const [id, text] of entries) {
    const old = text.match(/^取代 ([DS]\d+)\b/)?.[1]
    if (!old) continue
    if (!entries.has(old) || old[0] !== id[0] || Number(old.slice(1)) >= Number(id.slice(1))) {
      throw new Error(`${id} 应指向同类的较早编号，当前为 ${old}。`)
    }
    replacements.set(id, old)
  }
  return { entries, rules, replacements }
}

export function scope(before, after, paths, goal) {
  const required = new Set()
  const unmapped = new Set(paths.filter(path => path.startsWith('mom/') || path.startsWith('scripts/')))
  const errors = []
  for (const [id, body] of before.entries) {
    if (after.entries.get(id) !== body) errors.push(`请保留 ${id} 的原文，另加编号和取代依据。`)
  }
  const added = new Set([...after.entries.keys()].filter(id => !before.entries.has(id)))
  for (const id of added) {
    required.add(id)
    if (!after.rules.some(rule => rule.ids.includes(id))) errors.push(`请将 ${id} 关联到审查范围。`)
  }
  // A change to routing alone can drop coverage even when no other files change.
  for (const rule of before.rules) {
    for (const file of rule.files) {
      const remaining = after.rules.filter(next => next.files.includes(file)).flatMap(next => next.ids)
      for (const id of rule.ids) if (!remaining.includes(id)) required.add(id)
    }
  }
  for (const rule of [...before.rules, ...after.rules]) {
    const matches = paths.filter(path => rule.files.some(file => file.endsWith('/') ? path.startsWith(file) : path === file))
    for (const path of matches) unmapped.delete(path)
    if (matches.length || rule.terms.some(term => goal.toLowerCase().includes(term))) {
      for (const id of rule.ids) required.add(id)
    }
  }
  for (const path of unmapped) errors.push(`请在审查范围中标明 ${path} 涉及的决定和场景。`)
  if (!required.size && goal) {
    required.add('D9')
    required.add('S9')
  }
  return { required, added, errors }
}

export function review(text, { entries, replacements }, added) {
  const rows = table(text, 6)
  if (!rows.length) throw new Error('需要变更审查表。')
  const covered = new Set()
  for (const [decisions, scenarios, action, risk, reason, evidence] of rows) {
    const references = ids(decisions, scenarios, entries)
    const fresh = references.filter(id => added.has(id))
    if (!['保留', '新增', '取代'].includes(action)) throw new Error(`未知处理方式：${action}`)
    if ([risk, reason, evidence].some(value => /^(?:待填|待定|无|[-.…]+|TODO|TBD)$/i.test(value))) {
      throw new Error('请写明风险、选择依据和核查结果或缺口。')
    }
    if (action !== '保留' && !fresh.length) throw new Error(`${action}需要新编号。`)
    const superseding = fresh.filter(id => replacements.has(id))
    if (action === '取代' && (!superseding.length || superseding.some(id => !references.includes(replacements.get(id))))) {
      throw new Error('取代时请在设计基线中标明取代关系，在表中列出新旧编号。')
    }
    // A multi-commit review can include a later change preserving a newly added decision.
    for (const id of references) {
      if (!added.has(id) || action === '取代' || (action === '新增' && !replacements.has(id))) covered.add(id)
    }
  }
  return covered
}
