import { digest } from './project.mjs'

export const procedures = new Set(['recipe', 'skill', 'fix'])
export const runtimeKinds = new Set(['run', 'feedback', ...procedures])
export const runtimeLinks = new Set(['verifies', 'rates', 'evidence'])

function text(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 500
}

function object(value, name, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
    throw new Error(name + ' 需要非空对象。')
  }
  if (keys && Object.keys(value).some(key => !keys.includes(key))) throw new Error(name + ' 含未知字段。')
}

function lines(values, name, allowEmpty = false) {
  if (!Array.isArray(values) || (!values.length && !allowEmpty) || values.length > 32 || !values.every(text)) {
    throw new Error(name + ' 需要短文本数组，每项最多 500 字，最多 32 项。')
  }
}

function validateTarget(target, environment, blocked) {
  object(target, 'target', ['productVersion', 'branch', 'commit'])
  if (!text(target.productVersion) || ('branch' in target && !text(target.branch)) ||
      ('commit' in target && (!text(target.commit) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(target.commit)))) {
    throw new Error('请提供实际 productVersion，已知的 branch 和完整 commit。')
  }
  if (!blocked && /^(?:unknown|latest|n\/?a|未知|不详|待确认|最新)$/i.test(target.productVersion.trim())) {
    throw new Error('请核对实际加载的产物版本。无法确认时只记录阻塞。')
  }
  object(environment, 'environment')
  const entries = Object.entries(environment)
  if (entries.length > 24) throw new Error('environment 最多保存 24 项。')
  for (const [key, value] of entries) {
    if (!text(key)) throw new Error('环境字段名应为短文本。')
    if (/password|secret|auth(?:orization)?$|cookie|token$|api[-_ ]?key|密码|口令|凭据|令牌|私钥/i.test(key)) {
      throw new Error('请用角色或环境别名描述运行条件，移除凭据。')
    }
    if (Array.isArray(value)) lines(value, 'environment.' + key, true)
    else if (!text(value)) throw new Error('环境值应为短文本或短文本数组。')
  }
}

// Both the query and the observation describe the loaded artifact, not the checkout.
export function validateContext(context, blocked = false) {
  object(context, '运行条件', ['executor', 'target', 'environment', 'preconditions'])
  if (!text(context.executor)) throw new Error('请填写执行者 executor。')
  validateTarget(context.target, context.environment, blocked)
  lines(context.preconditions, 'preconditions', true)
}

function validateRun(run) {
  object(run, 'run', ['executor', 'target', 'environment', 'preconditions', 'at', 'mode', 'intent',
    'steps', 'expected', 'observed', 'result', 'artifacts'])
  const { executor, target, environment, preconditions } = run
  validateContext({ executor, target, environment, preconditions }, run.result === 'blocked')
  if (!text(run.at) || !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d\d:\d\d)$/.test(run.at) || !Number.isFinite(Date.parse(run.at))) {
    throw new Error('run.at 需要带时区的 ISO 运行时间。')
  }
  if (!text(run.intent) || !['live', 'simulated'].includes(run.mode) || !['passed', 'failed', 'blocked'].includes(run.result)) {
    throw new Error('请核对 run.intent、mode (live/simulated) 和 result (passed/failed/blocked)。')
  }
  lines(run.steps, 'steps', run.result === 'blocked')
  lines(run.expected, 'expected')
  lines(run.observed, 'observed')
  lines(run.artifacts, 'artifacts', run.result === 'blocked')
}

export function validateRuntime(record) {
  const { kind, run, procedure, rating, links } = record
  if ((kind === 'run') !== (run !== undefined) || procedures.has(kind) !== (procedure !== undefined) ||
      (kind === 'feedback') !== (rating !== undefined)) throw new Error('请核对运行、经验或反馈字段与 kind。')
  const verifies = links.some(edge => edge.type === 'verifies')
  const rates = links.filter(edge => edge.type === 'rates')
  const evidence = links.filter(edge => edge.type === 'evidence')
  if ((verifies && kind !== 'run') || (rates.length && kind !== 'feedback') ||
      (evidence.length && !procedure && kind !== 'feedback')) {
    throw new Error('运行用 verifies 指向经验，经验和反馈用 evidence 引用已有运行。')
  }
  if (kind === 'run') {
    if (!['observed', 'reported'].includes(record.level)) throw new Error('运行记录请标明直接证据 observed 或转述 reported。')
    validateRun(run)
  }
  if (procedures.has(kind)) {
    object(procedure, 'procedure', ['steps', 'inputs', 'executor', 'symptom'])
    if (!record.check) throw new Error('经验须用 check 说明如何核验结果。')
    const unresolved = kind === 'fix' && record.level === 'inferred' && record.state !== 'active'
    lines(procedure.steps, 'procedure.steps', unresolved)
    if (kind === 'skill' || 'inputs' in procedure) lines(procedure.inputs, 'procedure.inputs', true)
    if ((kind === 'skill' || 'executor' in procedure) && !text(procedure.executor)) throw new Error('请填写执行能力的 executor。')
    if ((kind === 'fix' || 'symptom' in procedure) && !text(procedure.symptom)) throw new Error('请填写故障现象 symptom。')
  }
  if (kind === 'feedback') {
    if (rates.length !== 1 || evidence.length > 1 || !['useful', 'confirmed', 'outdated', 'wrong'].includes(rating)) {
      throw new Error('用 rates 指向一条经验，反馈可用 useful、confirmed、outdated、wrong。')
    }
    if (rating === 'confirmed' && (record.level !== 'user' || !evidence.length)) {
      throw new Error('confirmed 需要开发者明确确认，并通过 evidence 引用一次实机运行。')
    }
  }
}

export function validateRuntimeLinks(record, graph, basis) {
  for (const link of record.links) {
    if (!runtimeLinks.has(link.type)) continue
    const target = graph.get(link.to)
    if (link.rev > target.rev || link.rev !== basis[link.to]) {
      throw new Error('关联修订不存在或同一目标指定了不同修订，请核对 ' + link.to)
    }
    if (['verifies', 'rates'].includes(link.type) && !procedures.has(target.kind)) {
      throw new Error(link.type + ' 只可引用 recipe、skill 或 fix。')
    }
    if (link.type === 'evidence' && target.kind !== 'run') {
      throw new Error(link.type + ' 需要引用运行记录。')
    }
    if (link.type === 'evidence' && record.rating === 'confirmed' && link.rev === target.rev &&
        (target.level !== 'observed' || target.run.mode !== 'live' || target.run.result !== 'passed')) {
      throw new Error('明确确认需要指向有直接证据的实机通过记录。')
    }
  }
}

// Agents can return the observation directly. Keep their result separate from a product rule.
export function describeRun(item) {
  const { intent, target, executor, observed, expected, mode, result } = item.run ?? {}
  return {
    title: intent, claim: [mode, result, observed?.[0]].join(' · '), why: '预期为' + expected?.[0],
    scope: executor + ' / ' + target?.productVersion,
    ...item,
  }
}

function contextOf({ executor, target, environment, preconditions }) {
  return { executor, target, environment, preconditions }
}

// Object order and the order of flags are immaterial. Steps and assertions stay ordered.
function contextKey({ executor, target, environment, preconditions }) {
  const settings = Object.keys(environment).sort().map(key => {
    const value = environment[key]
    return [key, Array.isArray(value) ? value.toSorted() : value]
  })
  return JSON.stringify([executor, target.productVersion, target.branch, target.commit, settings, preconditions.toSorted()])
}

// Look for a pair. A summary that cites both reports must not hide the original pair.
function independentPair(passes) {
  const seen = []
  for (const { id, source, run } of passes) {
    const refs = run.artifacts.map(ref => ref.trim())
    const other = seen.find(item => item.source !== source.trim() && !refs.some(ref => item.refs.has(ref)))
    if (other) return [other.id, id]
    seen.push({ id, source: source.trim(), refs: new Set(refs) })
  }
  return []
}

function linkedEvidence(node, graph, incident) {
  const runs = new Map()
  const feedback = []
  const outdated = new Set()
  for (const edge of incident) {
    const rating = edge.reverse && edge.type === 'rates'
    const observation = edge.reverse ? edge.type === 'verifies' : edge.type === 'evidence'
    if (!observation && !rating) continue
    const item = graph.get(edge.to)
    // An explicit verification of an old procedure takes precedence over a copied backlink.
    if (!edge.reverse && item.links.some(link => link.type === 'verifies' && link.to === node.id && link.rev !== node.rev)) {
      outdated.add(item.id)
      continue
    }
    if (edge.changed || item.state !== 'active') {
      outdated.add(item.id)
      // A correction from pass to failure invalidates the earlier observation.
      // A report for an older procedure must never be applied to the new one.
      if (edge.reverse || item.state !== 'active' || item.run.result !== 'failed') continue
    }
    if (rating) feedback.push(item)
    else runs.set(item.id, item)
  }
  return { runs, feedback, outdated }
}

function observationsByContext(node, runs, eligible) {
  const groups = new Map()
  for (const item of runs.values()) {
    const { run } = item
    if (item.level !== 'observed' || run.mode !== 'live' || run.result === 'blocked') continue
    if (node.procedure.executor && node.procedure.executor !== run.executor) continue
    const key = contextKey(run)
    if (!groups.has(key)) groups.set(key, { ...contextOf(run), passes: [], failures: [], concerns: [] })
    const group = groups.get(key)
    if (run.result === 'failed') group.failures.push(item.id)
    else if (eligible(item)) group.passes.push(item)
  }
  return groups
}

// Derive eligibility from the visible revision graph. Backfills and corrections must
// produce the same result as a live write, including in historical snapshots.
export function evaluateExperience(node, graph, incident, eligible, context) {
  const { runs, feedback, outdated } = linkedEvidence(node, graph, incident)
  const groups = observationsByContext(node, runs, eligible)
  const confirmed = new Set()
  const concerns = []
  for (const item of feedback) {
    const link = item.links.find(link => link.type === 'evidence')
    const observation = link && runs.get(link.to)
    if (link && observation?.rev !== link.rev) {
      outdated.add(item.id)
      continue
    }
    if (item.rating === 'wrong' || item.rating === 'outdated') {
      const group = observation && groups.get(contextKey(observation.run))
      if (group) group.concerns.push(item.id)
      else concerns.push(item.id)
    }
    if (item.rating === 'confirmed' && eligible(item)) confirmed.add(link.to)
  }
  const conditions = []
  const requested = context && contextKey(context)
  for (const [key, group] of groups) {
    const passes = group.passes.map(item => item.id)
    const pair = independentPair(group.passes)
    const acknowledged = passes.filter(id => confirmed.has(id))
    const consistent = new Set(group.passes.map(item => JSON.stringify(item.run.expected))).size <= 1
    const disputed = !consistent || group.failures.length > 0 || group.concerns.length > 0
    conditions.push({ ...group, passes, pair, confirmed: acknowledged, consistent, disputed, matches: key === requested })
  }
  const applicable = context ? conditions.filter(group => group.matches) : conditions
  let status = 'candidate'
  if (concerns.length || applicable.some(group => group.disputed)) status = 'review'
  else if (applicable.some(group => group.pair.length || group.confirmed.length)) status = context ? 'current' : 'check-runtime'
  else if (context && conditions.length && !applicable.length) status = 'check-runtime'
  else if (outdated.size) status = 'review'
  const observations = [...runs.values()].map(({ id, rev, run }) => ({ id, rev, at: run.at, mode: run.mode, result: run.result }))
  return { status, experience: { conditions, concerns, outdated: [...outdated], runs: observations, feedback: feedback.map(item => item.id) } }
}

// A failed check is evidence of a symptom. It supplies neither a cause nor a remedy.
export function failureCandidate(record) {
  const { run, id, source, scope, work } = record
  if (run?.mode !== 'live' || run.result !== 'failed' || record.level !== 'observed' || record.state !== 'active') return
  const symptom = run.observed[0]
  return {
    id: 'fix/' + digest(id).slice(0, 24), kind: 'fix', state: 'open', level: 'inferred',
    title: '待查 · ' + run.intent, claim: symptom, why: '实机结果与预期不符，原因和处理办法待查。',
    scope, source, work, procedure: { symptom, steps: [] },
    check: '核对运行 ' + id + ' 的前提和实际结果，再验证处理办法。',
    links: [{ type: 'consumes', to: id, why: '记录首次失败的现象，处理办法另行验证。' }],
  }
}
