import { DatabaseSync, backup } from 'node:sqlite'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from './project.mjs'

export const format = 2
export const version = '0.6.2'

export function storeFormat(db) {
  return db.prepare('PRAGMA user_version').get().user_version
}

export function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function openStore(project, { hook = false } = {}) {
  mkdirSync(project.data, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(project.data, 'memory.sqlite'))
  db.exec(hook ? 'PRAGMA busy_timeout = 500' : 'PRAGMA busy_timeout = 10000')
  const schema = storeFormat(db)
  if (schema > format) throw new Error('记忆库版本较新，请升级 MoM。')
  db.exec('PRAGMA journal_mode = WAL')
  if (!schema) transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS revisions (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL, rev INTEGER NOT NULL,
      recorded TEXT NOT NULL, content TEXT NOT NULL, UNIQUE(id, rev)
    );
    CREATE VIEW IF NOT EXISTS current AS
      SELECT * FROM revisions WHERE seq IN (SELECT MAX(seq) FROM revisions GROUP BY id);
    CREATE TABLE IF NOT EXISTS batches (
      token TEXT PRIMARY KEY, work TEXT NOT NULL, result TEXT, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS processed (event TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS cursors (track TEXT PRIMARY KEY, state TEXT NOT NULL);
    PRAGMA user_version = ${format};
  `))
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_index (file TEXT PRIMARY KEY, stamp TEXT, items TEXT);
    CREATE TABLE IF NOT EXISTS auto_activity (event TEXT PRIMARY KEY, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS auto_sessions (
      session TEXT PRIMARY KEY, generation INTEGER NOT NULL, focus TEXT NOT NULL,
      seen INTEGER NOT NULL, checkpoint INTEGER NOT NULL, bytes INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auto_turns (
      session TEXT NOT NULL, turn TEXT NOT NULL, ticket TEXT UNIQUE NOT NULL,
      transcript TEXT, stage TEXT NOT NULL, priority INTEGER NOT NULL, started INTEGER NOT NULL,
      PRIMARY KEY (session, turn)
    );
    CREATE INDEX IF NOT EXISTS auto_pending ON auto_turns(stage, priority DESC, started);
  `)
  return db
}

export function unpack(row) {
  return { ...JSON.parse(row.content), rev: row.rev, recorded: row.recorded }
}

export function loadGraph(db, at) {
  const rows = at ? db.prepare(`SELECT * FROM revisions WHERE seq IN
    (SELECT MAX(seq) FROM revisions WHERE recorded <= ? GROUP BY id)`).all(at)
    : db.prepare('SELECT * FROM current').all()
  return new Map(rows.map(row => [row.id, unpack(row)]))
}

// Pending work contains only source fingerprints and cursors, never chat messages.
export function offer(db, work) {
  const data = JSON.stringify(work)
  const token = digest(data).slice(0, 24)
  db.prepare('INSERT OR IGNORE INTO batches VALUES (?, ?, NULL, ?)').run(token, data, Date.now())
  return token
}

export function position(db, track) {
  return db.prepare('SELECT state FROM cursors WHERE track = ?').get(track)?.state ?? null
}

export function generation(db) {
  return db.prepare('SELECT COALESCE(MAX(seq),0) AS value FROM revisions').get().value
}

export function applyBatch(db, token, input, base, save) {
  return transaction(db, () => {
    const batch = token && db.prepare('SELECT * FROM batches WHERE token = ?').get(token)
    if (token && !batch) throw new Error('批次不存在，请重新读取。')
    const fingerprint = digest(JSON.stringify(input))
    if (batch?.result) {
      if (batch.result !== fingerprint) throw new Error('该批次已由另一次写入处理，请重新读取。')
      return { alreadyProcessed: true }
    }
    const work = batch && JSON.parse(batch.work)
    const expected = base ?? work?.base
    if (expected !== undefined && generation(db) !== expected) {
      throw new Error('认知已更新，请重新检查依赖后再写入。')
    }
    if (work?.track && position(db, work.track) !== work.before) {
      throw new Error('产品扫描进度已发生变化，请重新执行 sync。')
    }
    if (work?.events) {
      const add = db.prepare('INSERT OR IGNORE INTO processed VALUES (?)')
      for (const event of work.events) {
        if (!add.run(event).changes) throw new Error('会话批次重叠，请重新读取。')
      }
    }
    if (work?.turns) {
      const finish = db.prepare(`UPDATE auto_turns SET stage = 'done', transcript = NULL
        WHERE ticket = ? AND stage IN ('open', 'ready')`)
      for (const ticket of work.turns) {
        if (!finish.run(ticket).changes) throw new Error('对话已由其他会话处理，请重新读取待提炼批次。')
      }
    }
    const saved = save(expected)
    // A later prompt or explicit context selection wins over a late acknowledgement.
    if (work?.pendingFocus) {
      const { session, seen, entries } = work.pendingFocus
      db.prepare('UPDATE auto_sessions SET generation = ?, focus = ? WHERE session = ? AND seen = ?')
        .run(work.base, JSON.stringify(entries), session, seen)
    }
    if (work?.track) db.prepare('INSERT OR REPLACE INTO cursors VALUES (?,?)').run(work.track, work.after)
    if (batch) db.prepare('UPDATE batches SET result = ? WHERE token = ?').run(fingerprint, token)
    return { saved, generation: generation(db), batch: token, processed: work?.events?.length }
  })
}

export async function snapshot(db, project) {
  const folder = join(project.data, 'backups')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, `${Date.now()}-${process.pid}.sqlite`)
  if (existsSync(path)) throw new Error('备份已存在。')
  await backup(db, path)
  return { path, format: storeFormat(db) }
}

// Format 2 adds record types to the JSON payload. No revision or cursor is rewritten.
function enableRuntime(db) {
  if (storeFormat(db) !== 1) throw new Error('请核对迁移前的记忆库格式。')
  db.exec(`PRAGMA user_version = ${format}`)
  if (storeFormat(db) !== format) throw new Error('记忆库格式更新失败。')
}

function checkUpgrade(path) {
  const temp = path + '.migrating'
  copyFileSync(path, temp, constants.COPYFILE_EXCL)
  let copy
  try {
    copy = new DatabaseSync(temp)
    transaction(copy, () => enableRuntime(copy))
    if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('升级副本未通过完整性检查。')
    return generation(copy)
  } finally {
    copy?.close()
    rmSync(temp)
  }
}

// A concurrent write during the backup invalidates the migration, not the backup.
export async function upgrade(db, project) {
  if (storeFormat(db) === format) return { format, changed: false }
  const dataVersion = () => db.prepare('PRAGMA data_version').get().data_version
  const before = dataVersion()
  const backup = await snapshot(db, project)
  const checked = checkUpgrade(backup.path)
  return transaction(db, () => {
    if (dataVersion() !== before || generation(db) !== checked) throw new Error('备份期间有其他写入，请重新执行 upgrade。')
    enableRuntime(db)
    return { format, changed: true, backup }
  })
}

export function exportJournal(db, project, path) {
  const rows = db.prepare('SELECT id,rev,recorded,content FROM revisions ORDER BY seq').all()
  const lines = [{ format: storeFormat(db), project: project.id, count: rows.length }, ...rows.map(unpack)]
  writeFileSync(path, lines.map(entry => JSON.stringify(entry)).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  return { path, revisions: rows.length }
}

export function readJournal(project, path) {
  const lines = readFileSync(path, 'utf8').trim().split(/\r?\n/)
  const [header, ...rows] = lines.map((line, index) => {
    try { return JSON.parse(line) } catch { throw new Error(`导出文件第 ${index + 1} 行格式无效。`) }
  })
  if (![1, format].includes(header?.format) || header.project !== project.id || header.count !== rows.length) {
    throw new Error('导出文件的格式、所属项目或条数不匹配。')
  }
  return { format: header.format, rows }
}
