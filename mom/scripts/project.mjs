import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve, basename, sep } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'

export const digest = text => createHash('sha256').update(text).digest('hex')

export function git(cwd, args, optional = false) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8', maxBuffer: 96 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd()
  } catch (error) {
    if (optional && error instanceof Error && 'status' in error && error.status) return ''
    throw new Error(`Git ${args[0]} 失败，请核对工作区、引用与本地历史。`)
  }
}

export function localPath(path) {
  const absolute = resolve(path).replace(/^\\\\\?\\/, '')
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

// Different clone protocols for one repository must resolve to the same identity.
export function remoteKey(remote) {
  if (!remote) return null
  const scp = remote.match(/^(?:[^@/]+@)?([^/:]+):([^/].*)$/)
  if (/^[a-z]:[\\/]/i.test(remote)) return null
  try {
    const url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : remote)
    if (!url.hostname) return null
    const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/i, '')
    return digest(`git:${url.host.toLowerCase()}${path}`)
  } catch {
    return null
  }
}

export function projectAt(directory) {
  const cwd = realpathSync(directory)
  const root = git(cwd, ['rev-parse', '--show-toplevel'], true)
  const folder = root ? realpathSync(root) : cwd
  const remote = root && git(folder, ['remote', 'get-url', 'origin'], true)
  const id = remoteKey(remote) ?? digest('path:' + localPath(folder))
  const home = resolve(process.env.MOM_HOME || join(homedir(), '.mom'))
  if (localPath(home) === localPath(folder) || localPath(home).startsWith(localPath(folder) + sep)) {
    throw new Error('请把 MOM_HOME 放到工作区之外。')
  }
  const data = join(home, 'projects', id)
  const branch = root && git(folder, ['branch', '--show-current'], true)
  const head = root && git(folder, ['rev-parse', '--verify', 'HEAD'], true)
  const profile = join(data, 'profile.md')
  return { id, folder, name: basename(folder), data, branch, head,
    profile: existsSync(profile) ? profile : null }
}
