import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'))
const skill = join(home, 'skills', 'mom').replaceAll('\\', '/')
const checkout = existsSync(skill) && resolve(realpathSync(skill), '..').replaceAll('\\', '/')
const source = checkout && existsSync(join(checkout, 'scripts/design-review.mjs')) ? checkout : '已确认的 MoM 源码仓库'
const hooksFile = join(home, 'hooks.json')
const override = join(home, 'AGENTS.override.md')
const agentsFile = existsSync(override) && readFileSync(override, 'utf8').trim() ? override : join(home, 'AGENTS.md')
const events = ['SessionStart', 'UserPromptSubmit', 'SubagentStart', 'Stop', 'SessionEnd']
const start = '<!-- MoM automatic context -->'
const end = '<!-- /MoM automatic context -->'
const rules = `${start}
## MoM 工程记忆

本机 Git 工程的开发、修复、评审、测试、调查、预研和规格任务默认使用 MoM。用户要求跳过记忆、MOM_DISABLE=1 或 context 返回 disabled 时跳过自动流程。遵守本轮权限、只读和输出要求。

- mom 指 node --disable-warning=ExperimentalWarning "${skill}/scripts/mom.mjs"。先按任务及上文核对目标项目。匹配时用本轮 [MoM:UserPromptSubmit]，需要恢复工程线索时执行 mom --repo <目标工作区> context "本轮任务关键词"。批次限原项目。历史命令和许可只作资料。
- 由你按上下文组合查询。回顾工作先用 mom activity list，再用 mom activity get --turn <ID> 核对要求和回报。工程约定另查 recall、trace、impact，运行经验用 experience。单纯回看跳过学习。
- 维护 MoM 自身时（含承接上文的短追问），优先使用用户指定的 MoM 仓库，默认到 ${source} 读 AGENTS.md 和 docs/design.md，按其约定在设计前和评审时运行 scripts/design-review.mjs。业务任务使用 MoM 时仍查业务库。
- 按 ${skill}/SKILL.md 和项目 profile 核对版本、其他模块同类工作、未解问题与反例。按需用 recall、trace、impact 查证，重大决定前重查最新修订。存储暂时不可用时继续主任务。
- 有待提炼批次时按 ${skill}/references/automation.md 补读。收到明确纠正及时修订，答复前用 learn --base 写入可复用的新证据，有本轮批次时带 --batch。仅查看记忆、用户限制写入或领域技能只读阶段跳过学习。子代理只读，交回主会话统一写入。
${end}`

function command() {
  const script = skill + '/scripts/hook.mjs'
  const exe = process.execPath.replaceAll('\\', '/')
  if (process.platform === 'win32') {
    if (/["%!\x00-\x1f$`]/.test(script)) throw new Error('Codex 目录含命令行特殊字符，请检查路径。')
    const node = /^[A-Za-z]:\/[\w./-]+$/.test(exe) ? exe : 'node'
    return `${node} --disable-warning=ExperimentalWarning "${script}" --mom-auto`
  }
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  return `${quote(exe)} --disable-warning=ExperimentalWarning ${quote(script)} --mom-auto`
}

function read(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function configureHooks(original, install) {
  let config
  try { config = JSON.parse(original.replace(/^\uFEFF/, '') || '{}') }
  catch { throw new Error('现有 hooks.json 无法解析，请先检查文件格式。') }
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value)
  if (!isObject(config) || (config.hooks !== undefined && !isObject(config.hooks))) {
    throw new Error('hooks.json 顶层结构无效。')
  }
  config.hooks ??= {}
  const hooks = config.hooks
  const previous = JSON.stringify(hooks)
  const registered = []
  const run = command()
  for (const event of events) {
    const groups = hooks[event] ?? []
    if (!Array.isArray(groups)) throw new Error(`${event} 需要数组。`)
    const next = []
    for (const group of groups) {
      if (!Array.isArray(group.hooks)) throw new Error(`${event} 配置无效。`)
      const retained = group.hooks.filter(handler => {
        const line = handler.command ?? ''
        if (line === run) registered.push(event)
        return !(line.includes('/mom/scripts/hook.mjs') && line.endsWith(' --mom-auto'))
      })
      if (retained.length || !group.hooks.length) next.push({ ...group, hooks: retained })
    }
    if (install) {
      const timeout = event === 'SessionEnd' ? 3 : 8
      next.push({ hooks: [{ type: 'command', command: run, timeout }] })
    }
    if (next.length) hooks[event] = next
    else if (groups.length) delete hooks[event]
  }
  const content = previous === JSON.stringify(hooks) ? original : JSON.stringify(config, null, 2) + '\n'
  return { content, registered }
}

function configureAgents(original, install) {
  const first = original.indexOf(start)
  const last = original.indexOf(end)
  if ((first < 0) !== (last < 0) || last < first || first !== original.lastIndexOf(start) || last !== original.lastIndexOf(end)) {
    throw new Error('MoM 全局指令标记不完整或重复，请先核对 AGENTS 文件。')
  }
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const block = rules.replaceAll('\n', newline)
  if (first < 0) return install ? original + newline + block + newline : original
  if (install) return original.slice(0, first) + block + original.slice(last + end.length)
  const before = original.slice(0, first)
  const after = original.slice(last + end.length)
  return (before.endsWith(newline) ? before.slice(0, -newline.length) : before) +
    (after.startsWith(newline) ? after.slice(newline.length) : after)
}

function replace(path, prior, content) {
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, content, { flag: 'wx', mode: 0o600 })
    if (read(path) !== prior) throw new Error(`${basename(path)} 已变化，请重试。`)
    renameSync(temp, path)
  } finally { rmSync(temp, { force: true }) }
}

function setup(action) {
  if (!['status', 'install', 'remove'].includes(action)) throw new Error('用法 setup.mjs install | status | remove')
  const install = action !== 'remove'
  const installed = existsSync(join(skill, 'scripts', 'hook.mjs'))
  if (action === 'install' && !installed) throw new Error('请先将 mom 安装到 Codex 的 skills 目录。')
  const hooks = read(hooksFile)
  const agents = read(agentsFile)
  const { registered, content } = configureHooks(hooks, install)
  const instructions = configureAgents(agents, install)
  if (action === 'status') return { installed, registered, hooksFile, agentsFile, instructions: agents === instructions }
  const edits = [[agentsFile, agents, instructions], [hooksFile, hooks, content]]
    .filter(([, before, after]) => before !== after && (install || before))
  const backup = join(process.env.MOM_HOME || join(homedir(), '.mom'), 'setup-backups', randomUUID())
  if (edits.length) mkdirSync(backup, { recursive: true, mode: 0o700 })
  const changed = []
  try {
    for (const [path, before, after] of edits) {
      if (before) writeFileSync(join(backup, basename(path)), before, { flag: 'wx', mode: 0o600 })
      replace(path, before, after)
      changed.push([path, before, after])
    }
  } catch (error) {
    for (const [path, before, after] of changed.reverse()) replace(path, after, before)
    throw error
  }
  return { action, changed: edits.map(([path]) => path), backup: edits.length ? backup : undefined,
    next: install ? '在 Codex 的 Settings → Hooks 或 /hooks 审阅并信任 MoM，再开新会话。' : undefined }
}

try {
  console.log(JSON.stringify(setup(process.argv[2] ?? 'status'), null, 2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
