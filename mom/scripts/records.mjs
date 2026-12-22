import { isDeepStrictEqual } from 'node:util'
import { loadGraph, storeFormat, transaction } from './store.mjs'
import { describeRun, failureCandidate, runtimeKinds, runtimeLinks, validateRuntime, validateRuntimeLinks } from './experience.mjs'

const kinds = ['principle', 'policy', 'workflow', 'problem', 'capability', 'decision',
  'hypothesis', 'case', 'artifact', 'preference', 'lesson', ...runtimeKinds]
const states = ['active', 'open', 'review', 'rejected', 'retired']
const levels = ['user', 'observed', 'reported', 'inferred']
const relations = ['depends', 'provides', 'consumes', 'produces', 'derived', 'supports',
  'conflicts', 'exception', 'candidate', 'constrains', 'alternative', 'related', ...runtimeLinks]
const structured = ['work', 'needs', 'links', 'run', 'procedure']
const fields = ['id', 'kind', 'state', 'level', 'title', 'claim', 'why', 'scope', 'source',
  ...structured, 'check', 'since', 'until', 'reason', 'rating']
const required = ['id', 'title', 'claim', 'scope', 'source', 'why']
const idFormat = /^[\p{L}\d][\p{L}\d._:/-]{0,159}$/u

function validText(value) {
  return typeof value === 'string' && value.trim() && value.length <= 2000
}

function list(value, field) {
  if (!Array.isArray(value) || !value.every(validText)) throw new Error(`${field} 应为短文本数组。`)
}

function validate(record, previous, format) {
  for (const key of Object.keys(record)) {
    if (!fields.includes(key)) throw new Error(`未识别字段 ${key}。`)
    if (!structured.includes(key) && !validText(record[key])) {
      throw new Error(`${key} 应为非空短文本。`)
    }
  }
  if (!required.every(key => validText(record[key])) || !idFormat.test(record.id)) {
    throw new Error(`需要稳定的 id 和 ${required.slice(1).join('、')}。`)
  }
  if (!kinds.includes(record.kind) || !levels.includes(record.level) || !states.includes(record.state)) {
    throw new Error('请核对 kind、level、state 的取值。')
  }
  for (const commit of [record.since, record.until]) {
    if (commit && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('提交范围须用完整提交 ID。')
  }
  list(record.work, 'work')
  if (!Array.isArray(record.needs) || !Array.isArray(record.links)) throw new Error('needs 和 links 应为数组。')
  for (const group of record.needs) {
    list(group, 'needs[]')
    if (!group.length) throw new Error('前提组不能为空。')
  }
  for (const edge of record.links) {
    const pinned = runtimeLinks.has(edge.type)
    if (!relations.includes(edge.type) || !validText(edge.to) || !validText(edge.why) ||
        Object.keys(edge).some(key => !['type', 'to', 'why'].includes(key) && !(pinned && key === 'rev'))) {
      throw new Error('每条关联都要有 type、to、why。')
    }
    if (pinned && (!Number.isSafeInteger(edge.rev) || edge.rev < 1)) {
      throw new Error('运行、经验和反馈之间的关联需要 rev，填写实际核对的修订号。')
    }
  }
  if ((record.kind === 'hypothesis' || record.links.some(e => e.type === 'candidate')) && !record.check) {
    throw new Error('潜在联动需要 check 说明怎么证实或排除。')
  }
  if (runtimeKinds.has(record.kind) || runtimeKinds.has(previous?.kind)) {
    if (format < 2) throw new Error('运行与经验需要格式 2，请先用 mom upgrade 备份并启用。')
    if (previous && previous.kind !== record.kind) throw new Error('运行、经验和反馈各用独立 id，修订时保留类型。')
  }
  validateRuntime(record)
  if (previous && record.procedure && (previous.check !== record.check || !isDeepStrictEqual(previous.procedure, record.procedure))) {
    const prior = new Set(previous.links.filter(link => link.type === 'evidence').map(link => link.to))
    if (record.links.some(link => link.type === 'evidence' && prior.has(link.to))) {
      throw new Error('步骤或核验方法已变，请用 related 保留原运行，另行核验新步骤。')
    }
  }
}

export function dependencies(record) {
  return [...new Set([...record.needs.flat(), ...record.links.map(edge => edge.to)])]
}

function validateTargets(record, graph, basis) {
  for (const id of dependencies(record)) {
    if (id === record.id || !graph.has(id)) throw new Error(`${record.id} 引用了自身或未知记录 ${id}。`)
  }
  validateRuntimeLinks(record, graph, basis)
}

function append(db, record, rev, recorded, basis) {
  const content = JSON.stringify({ ...record, basis })
  db.prepare('INSERT INTO revisions (id,rev,recorded,content) VALUES (?,?,?,?)')
    .run(record.id, rev, recorded, content)
}

// Insert a whole decision and its prerequisites against one consistent revision map.
export function saveRecords(db, items, base) {
  if (!Array.isArray(items)) throw new Error('请提交记录数组。')
  if (base === undefined && items.some(item => runtimeKinds.has(item.kind))) {
    throw new Error('请先查阅最新经验，用 learn --base 指定已核对的版本。')
  }
  const graph = loadGraph(db)
  const format = storeFormat(db)
  const pending = new Map()
  const now = new Date().toISOString()
  function stage({ expected = 0, ...item }) {
    const previous = graph.get(item.id)
    const state = item.kind === 'hypothesis' || item.level === 'inferred' ? 'open' : 'active'
    const content = item.kind === 'run' ? describeRun(item) : item
    const record = { state, work: [], needs: [], links: [], ...content }
    validate(record, previous, format)
    // Repeated delivery of the same observation by two skills counts once.
    if (previous && expected === 0 && ['run', 'feedback'].includes(item.kind)) {
      const { rev, recorded, basis, ...stored } = previous
      if (isDeepStrictEqual(stored, record)) return
    }
    if (pending.has(item.id)) throw new Error('同批中每个 id 只能写一次。')
    if ((previous?.rev ?? 0) !== expected) throw new Error(`${item.id} 已更新，请先读最新修订。`)
    if (previous && !item.reason) throw new Error('修订需要 reason，说明依据和变化。')
    const rev = expected + 1
    pending.set(item.id, { record, rev })
    graph.set(item.id, { ...record, rev })
  }
  for (const item of items) stage(item)
  for (const { record } of pending.values()) {
    const fix = failureCandidate(record)
    if (fix && !graph.has(fix.id)) stage(fix)
  }
  const saved = []
  for (const [id, { record, rev }] of pending) {
    const basis = Object.fromEntries(dependencies(record).map(key => [key, graph.get(key)?.rev]))
    // A late report still refers to the procedure that the executor actually used.
    for (const link of record.links) {
      if (runtimeLinks.has(link.type)) basis[link.to] = link.rev
    }
    validateTargets(record, graph, basis)
    append(db, record, rev, now, basis)
    saved.push({ id, rev })
  }
  return saved
}

export function importJournal(db, { rows, format }) {
  return transaction(db, () => {
    if (['revisions', 'processed', 'cursors'].some(name => db.prepare(`SELECT 1 FROM ${name} LIMIT 1`).get())) {
      throw new Error('只允许导入到空项目库。')
    }
    const graph = new Map()
    if (format > storeFormat(db)) throw new Error('导入新版记录前请先用 mom upgrade 备份并启用新格式。')
    for (const { rev, recorded, basis, ...record } of rows) {
      validate(record, graph.get(record.id), format)
      if (rev !== (graph.get(record.id)?.rev ?? 0) + 1 || !Number.isFinite(Date.parse(recorded))) {
        throw new Error('修订序列或时间无效。')
      }
      graph.set(record.id, { ...record, rev })
      append(db, record, rev, recorded, basis)
    }
    for (const row of rows) {
      validateTargets(row, graph, row.basis)
      for (const target of dependencies(row)) {
        const n = row.basis[target]
        if (!Number.isInteger(n) || n < 1 || n > graph.get(target).rev) throw new Error('前提修订缺失。')
      }
    }
    return { imported: rows.length }
  })
}
