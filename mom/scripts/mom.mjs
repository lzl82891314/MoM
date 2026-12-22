import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { projectAt } from './project.mjs'
import { applyBatch, exportJournal, generation, loadGraph, openStore, readJournal,
  snapshot, storeFormat, unpack, upgrade, version } from './store.mjs'
import { importJournal, saveRecords } from './records.mjs'
import { search } from './graph.mjs'
import { renderGraph, refreshGraph } from './render.mjs'
import { getActivity, history, inbox, listActivity, listProjects } from './sessions.mjs'
import { automationStatus, context } from './context.mjs'
import { sync } from './sync.mjs'

const help = `MoM ${version} · Node.js 22.19+ · 全局选项 --repo <工作区>
  status                            项目、配置位置和同步进度
  context <任务关键词>                 本轮精简上下文和上次检索后的共享更新
  activity list [--since 3h] [--before 时间] [--limit n] [--session ID | --other-sessions] [--workspace 目录名]
                                    按用户消息时间列出同项目任务，默认近 24 小时
  activity get --turn ID [--session ID] [--before 时间]  查看指定轮次的要求、进度和回报
  inbox [--limit n]                 读取自动收集的待提炼对话批次
  list [--kind 类型] [--offset n]    列出认知和常用的工作标签
  recall <目标> [--work 动作]        检索上下文和跨模块联动候选，可重复 --work
  experience <关键词或ID> [--kind recipe|skill|fix] [--file 运行条件.json]  查经验和反例，--file - 读标准输入
  trace <id> | impact <id>          追溯依据或反查下游影响，--depth n
  revisions <id>                    查看历次修订
  graph [--at ISO时间]               生成本项目的离线交互图谱与审计清单
  sync [--ref 引用] [--prefix 目录]   Git 变更或基线分批阅读，--overview 看概况，--watch 从现在开始
  sessions [--months 1|2]           Codex 回溯，--from 日期 --before 日期 --overview，--projects 枚举项目
  learn [--file 路径] [--batch 标识] [--base 版本]  写入 JSON 数组，默认从标准输入读取
  upgrade                           备份当前项目的旧库并启用运行与经验记录
  backup | export <文件> | import <文件>
  查询支持 --limit n，认知查询支持 --at ISO时间。详见 references/commands.md。`

function integer(value, fallback, min, max) {
  if (value === undefined) return fallback
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(`数值范围 ${min} 到 ${max}。`)
  return number
}

function date(value) {
  const isoDay = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const time = new Date(isoDay ? value + 'T00:00:00' : value)
  if (!Number.isFinite(time.getTime()) || (isoDay && time.getDate() !== Number(value.slice(-2)))) {
    throw new Error('请使用 YYYY-MM-DD 或 ISO 时间。')
  }
  return time
}

function activityWindow({ since = '24h', before }) {
  const end = before === undefined ? Date.now() : date(before).getTime()
  const duration = /^(\d+)([mhd])$/.exec(since)
  if (!duration && !/^\d{4}-\d{2}-\d{2}/.test(since)) throw new Error('--since 需要 30m、3h、1d 或 ISO 日期时间。')
  const unit = { m: 60000, h: 3600000, d: 86400000 }
  const start = duration ? end - Number(duration[1]) * unit[duration[2]] : date(since).getTime()
  if (!Number.isFinite(new Date(start).getTime()) || start >= end) throw new Error('请核对 --since 和 --before 的时间范围。')
  return { start, end }
}

function windowFor(options) {
  if (options.months && options.from) throw new Error('请在 --from 和 --months 中选择一种。')
  const end = options.before ? date(options.before) : new Date()
  const start = options.from ? date(options.from) : new Date(end)
  if (!options.from) {
    start.setDate(1)
    start.setMonth(start.getMonth() - integer(options.months, 2, 1, 120))
    const last = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate()
    start.setDate(Math.min(end.getDate(), last))
  }
  if (start >= end) throw new Error('时间窗口为空。')
  return { start: start.getTime(), end: end.getTime() }
}

function readInput(file) {
  const input = readFileSync(file && file !== '-' ? file : 0, 'utf8').replace(/^\uFEFF/, '')
  try { return JSON.parse(input) } catch { throw new Error('请提供有效的 UTF-8 JSON。') }
}

function status(db, project) {
  return { version, format: storeFormat(db), generation: generation(db), ...project, automation: automationStatus(db),
    records: db.prepare("SELECT json_extract(content,'$.state') AS state, COUNT(*) AS count FROM current GROUP BY state").all(),
    historyProcessed: db.prepare('SELECT COUNT(*) AS count FROM processed').get().count,
    scans: db.prepare('SELECT * FROM cursors').all().map(row => ({
      track: JSON.parse(row.track), ...JSON.parse(row.state),
    })) }
}

function list(graph, options, limit) {
  const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER)
  const records = [...graph.values()].filter(row => !options.kind || row.kind === options.kind)
  const work = new Set(records.flatMap(r => r.work))
  return { total: records.length, work: [...work].sort().slice(0, 150),
    records: records.slice(offset, offset + limit).map(({ id, rev, title, state, level, kind, scope, work }) =>
      ({ id, rev, title, state, level, kind, scope, work })) }
}

const string = /** @type {const} */ ({ type: 'string', multiple: false })
const allowed = {
  'activity list': ['since', 'before', 'limit', 'session', 'other-sessions', 'workspace'],
  'activity get': ['turn', 'session', 'before'],
  status: [], context: [], inbox: ['limit'], list: ['kind', 'offset', 'limit', 'at'], recall: ['work', 'depth', 'limit', 'at'],
  trace: ['depth', 'limit', 'at'], impact: ['depth', 'limit', 'at'], revisions: [], graph: ['at'],
  sessions: ['months', 'from', 'before', 'limit', 'overview', 'directory', 'projects'],
  sync: ['ref', 'prefix', 'limit', 'overview', 'watch', 'realign'],
  experience: ['file', 'kind', 'limit', 'at'], upgrade: [],
  learn: ['file', 'batch', 'base'], backup: [], export: [], import: [],
}

async function main() {
  const { positionals: [name, arg, ...rest], values } = parseArgs({
    allowPositionals: true,
    options: { repo: string, work: { ...string, multiple: true, default: [] }, kind: string,
      limit: string, depth: string, offset: string, at: string, from: string, before: string,
      since: string, turn: string, session: string, workspace: string, 'other-sessions': { type: 'boolean' },
      months: string, directory: string, ref: string, prefix: string,
      overview: { type: 'boolean' }, watch: { type: 'boolean' }, realign: { type: 'boolean' }, projects: { type: 'boolean' },
      file: string, batch: string, base: string, help: { type: 'boolean' } },
  })
  if (values.help || !name || name === 'help') return help
  const command = name === 'activity' ? `activity ${arg}` : name
  if (name.includes(' ') || !Object.hasOwn(allowed, command)) throw new Error(help)
  const takesArg = ['trace', 'impact', 'recall', 'revisions', 'export', 'import', 'context', 'experience', 'activity'].includes(name)
  if (rest.length || (takesArg ? !arg?.trim() : arg !== undefined)) throw new Error(help)
  for (const key of Object.keys(values)) {
    if (key === 'repo' || (key === 'work' && !values.work.length)) continue
    if (!allowed[command].includes(key)) throw new Error(`${command} 不支持 --${key}。`)
  }
  if (values.projects) return await listProjects({ directory: values.directory, ...windowFor(values) })
  if ((name === 'context' || name === 'activity') && process.env.MOM_DISABLE === '1') return { disabled: true }
  const project = projectAt(values.repo || process.cwd())
  const defaults = { 'activity list': 10, sessions: 8, sync: 60, list: 30, impact: 40, inbox: 3 }
  const limit = integer(values.limit, defaults[command] ?? 12, 1, 500)
  const depth = integer(values.depth, command === 'recall' ? 2 : 6, 1, 32)
  const db = openStore(project)
  try {
    switch (command) {
      case 'status': return status(db, project)
      case 'context': return context(db, project, arg, process.env.CODEX_THREAD_ID)
      case 'activity list': {
        const excludeSession = values['other-sessions'] ? process.env.CODEX_THREAD_ID : undefined
        if (values['other-sessions'] && (!excludeSession || values.session !== undefined)) {
          throw new Error('--other-sessions 需要当前线程 ID，且与 --session 互斥。')
        }
        return await listActivity(db, project, { ...activityWindow(values), limit, excludeSession,
          session: values.session, workspace: values.workspace })
      }
      case 'activity get': {
        if (!values.turn?.trim()) throw new Error('activity get 需要 --turn ID。')
        const end = values.before === undefined ? Date.now() : date(values.before).getTime()
        return await getActivity(db, project, { turn: values.turn, session: values.session, end })
      }
      case 'inbox': return await inbox(db, project, limit)
      case 'graph': return renderGraph(db, project, values.at === undefined ? null : date(values.at).toISOString())
      case 'sync': return sync(db, project, { ...values, limit, prefix: values.prefix ?? '' })
      case 'sessions': return await history(db, project, { ...values, limit, ...windowFor(values) })
      case 'revisions': return db.prepare('SELECT * FROM revisions WHERE id = ? ORDER BY rev').all(arg).map(unpack)
      case 'learn': {
        const items = readInput(values.file)
        if (!Array.isArray(items) || (!items.length && !values.batch)) throw new Error('需要记录数组，空数组仅适用于确认批次。')
        const base = integer(values.base, undefined, 0, Number.MAX_SAFE_INTEGER)
        const result = applyBatch(db, values.batch, items, base, expected => saveRecords(db, items, expected))
        if (result.saved?.length) refreshGraph(db, project)
        return result
      }
      case 'upgrade': return await upgrade(db, project)
      case 'backup': return await snapshot(db, project)
      case 'export': return exportJournal(db, project, arg)
      case 'import': {
        const result = importJournal(db, readJournal(project, arg))
        if (result.imported) refreshGraph(db, project)
        return result
      }
      default: {
        const revision = generation(db)
        const graph = loadGraph(db, values.at && date(values.at).toISOString())
        const result = command === 'list' ? list(graph, values, limit)
          : search(graph, project, command, arg, { work: values.work, limit, depth, kind: values.kind,
            context: values.file === undefined ? undefined : readInput(values.file) })
        return { generation: revision, ...result }
      }
    }
  } finally { db.close() }
}

try {
  const result = await main()
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
