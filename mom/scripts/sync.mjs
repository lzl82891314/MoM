import { digest, git, localPath } from './project.mjs'
import { offer, position } from './store.mjs'

const highSignal = /contract|schema|migration|registr|provider|policy|[./_-]api[./_-]|readme|design[./_-]|docs?\/|model|protocol/i
const skip = /(?:^|\/)(?:node_modules|dist|target|\.git|vendor|coverage)\/|\.(?:map|woff2?|png|jpe?g|webp|ico|jar|zip|gif|mp[34]|pdf|lock|svg|ttf|pdb|dll|exe|class)$/i

function filesAt(project, start, end, prefix) {
  const args = start
    ? ['diff', '--no-ext-diff', '--name-only', '--no-renames', '-z', start, end]
    : ['ls-tree', '-r', '--name-only', '-z', end]
  if (prefix) args.push('--', `:(literal)${prefix}`)
  const files = git(project.folder, args).split('\0').filter(file => file && !skip.test(file))
  return files.sort((left, right) => Number(highSignal.test(right)) - Number(highSignal.test(left)))
}

function summarize(files) {
  const groups = new Map()
  for (const file of files) {
    const segments = file.split('/')
    const name = segments.length === 1 ? '.' : segments.slice(0, Math.min(2, segments.length - 1)).join('/')
    groups.set(name, (groups.get(name) ?? 0) + 1)
  }
  return Object.fromEntries(groups)
}

function cursorKey(project, target, prefix) {
  const name = git(project.folder, ['rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', target], true)
  if (name.startsWith('refs/remotes/')) return JSON.stringify([name.slice('refs/remotes/'.length), prefix])
  // Independent clones can have unrelated local branches with the same name.
  return JSON.stringify([name || target, prefix, digest(localPath(project.folder))])
}

function scanMode(start, end, base) {
  if (!start) return 'inventory'
  if (base === start) return 'incremental'
  return base === end ? 'behind' : 'diverged'
}

export function sync(db, project, { ref, prefix, limit, overview, watch, realign }) {
  if (!project.head) throw new Error('需要已有提交的 Git 工作区。')
  const target = ref || project.branch || 'HEAD'
  const resolved = git(project.folder, ['rev-parse', '--verify', '--end-of-options', target + '^{commit}'])
  const track = cursorKey(project, target, prefix)
  const before = position(db, track)
  const previous = before ? JSON.parse(before) : {}
  if (watch && (before || overview || realign)) throw new Error('watch 只用于首次登记一个版本线，不能重置进度。')
  // Finish a fixed snapshot before consuming new commits, even if the ref advances.
  const pendingExists = previous.pending && git(project.folder, ['rev-parse', '--verify',
    '--end-of-options', previous.pending + '^{commit}'], true)
  const end = pendingExists || resolved
  const baseline = previous.head
  const base = baseline && git(project.folder, ['merge-base', baseline, end], true)
  const reset = Boolean((baseline && !base) || (previous.pending && !pendingExists))
  const start = reset ? null : baseline
  const offset = reset ? 0 : previous.offset ?? 0
  const mode = scanMode(start, end, base)
  const info = { ref: target, prefix, mode, reset, start, end, resolved,
    checkout: project.head, differentCheckout: project.head !== end }
  if (!realign && (reset || (!pendingExists && (mode === 'behind' || mode === 'diverged')))) {
    return { ...info, baseline, pending: previous.pending, blocked: true,
      notice: '本地历史缺失、落后或已分叉。请核对最新集成引用。确认历史确已改写后用 --realign 重新比较。' }
  }
  if (start === end) return { ...info, upToDate: true }
  const generation = digest(JSON.stringify([before, end]))
  if (watch) {
    const after = JSON.stringify({ head: end, since: end, generation })
    const token = offer(db, { track, before, after })
    return { ...info, mode: 'watch', token, notice: '确认后只跟进后续变更，此前基线仍待按模块补读。' }
  }
  const paths = filesAt(project, start, end, prefix)
  const commits = start ? git(project.folder, ['log', '-n', '12', '--format=%h %s',
    `${start}..${end}`, '--', ...(prefix ? [`:(literal)${prefix}`] : [])]).split('\n').filter(Boolean) : []
  const result = { ...info, total: paths.length, offset, groups: summarize(paths.slice(offset)), commits }
  if (overview) return result
  const files = paths.slice(offset, offset + limit)
  const next = offset + files.length
  const remaining = paths.length - next
  const after = remaining ? { head: start, pending: end, offset: next } : { head: end }
  after.since = reset ? undefined : previous.since
  after.generation = generation
  const token = offer(db, { track, before, after: JSON.stringify(after), end, next })
  return { ...result, files, remaining, token }
}
