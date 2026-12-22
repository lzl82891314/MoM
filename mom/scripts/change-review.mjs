import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './project.mjs'
import { design, review, scope } from './design.mjs'

const baseline = 'docs/design.md'
const reviewPath = /^docs\/reviews\/[^/]+\.md$/

function commit(root, ref) {
  return git(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
}

function read(root, path, revision) {
  if (revision === undefined) return readFileSync(join(root, path), 'utf8')
  // An empty revision reads the index, including partially staged Markdown files.
  return git(root, ['show', revision + ':' + path])
}

function changed(root, base, target) {
  const args = ['diff', '--name-status', '--no-renames', '-z']
  if (target === '') args.push('--cached')
  args.push(base)
  if (target) args.push(target)
  const fields = git(root, [...args, '--']).split('\0')
  const changes = new Map()
  for (let i = 0; i + 1 < fields.length; i += 2) changes.set(fields[i + 1], fields[i])
  if (target === undefined) {
    const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
    for (const path of untracked.split('\0')) {
      if (path) changes.set(path, changes.has(path) ? 'M' : 'A')
    }
  }
  return changes
}

/**
 * @param {string} root
 * @param {{ ref?: string, head?: string, staged?: boolean, goal?: string }} [options]
 */
export function changeReview(root, { ref = 'HEAD', head, staged, goal = '' } = {}) {
  if (staged && head) throw new Error('--staged 和 --head 只能选择一个。')
  const base = commit(root, ref)
  let target
  if (staged) target = ''
  if (head) target = commit(root, head)
  const changes = changed(root, base, target)
  const before = design(read(root, baseline, base), true)
  const after = design(read(root, baseline, target))
  const paths = [...changes.keys()]
  const { required, added, errors } = scope(before, after, paths, goal)
  const covered = new Set()
  const records = []
  for (const [path, status] of changes) {
    if (!reviewPath.test(path)) continue
    if (status !== 'A') {
      errors.push(`${path} 已归档，请新增记录并引用原记录。`)
      continue
    }
    try {
      for (const id of review(read(root, path, target), after, added)) covered.add(id)
      records.push(path)
    } catch (error) { errors.push(`${path}：${error instanceof Error ? error.message : String(error)}`) }
  }
  const missing = [...required].filter(id => !covered.has(id))
  const candidates = Object.fromEntries([...required].map(id => [id, after.entries.get(id) ?? before.entries.get(id)]))
  return { base, target: target === '' ? 'index' : target ?? 'worktree', paths, candidates, records, missing, errors }
}
