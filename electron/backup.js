'use strict'

const fs = require('fs')
const path = require('path')
const Database = require('better-sqlite3')

async function saveSnapshot(sourcePath, destination, options) {
  const source = fs.realpathSync(sourcePath)
  const target = path.join(fs.realpathSync(path.dirname(destination)), path.basename(destination))
  const liveFiles = [source, source + '-wal', source + '-shm', source + '-journal']
  const resolved = fs.existsSync(target) ? fs.realpathSync(target) : target
  if (liveFiles.includes(resolved) || ['-wal', '-shm', '-journal'].some(s => fs.existsSync(target + s))) {
    throw new Error('Choose a backup file separate from the active database.')
  }
  const dir = fs.mkdtempSync(path.join(path.dirname(target), '.assetflow-snapshot-'))
  const stage = path.join(dir, 'snapshot.db')
  try {
    const reader = new Database(source, { readonly: true, fileMustExist: true })
    try {
      // Pin one committed revision without holding the application's writer connection.
      reader.exec('BEGIN')
      reader.prepare('SELECT count(*) FROM sqlite_schema').get()
      await reader.backup(stage, options)
    } finally { reader.close() }
    const snapshot = new Database(stage, { fileMustExist: true })
    let count
    try {
      snapshot.pragma('journal_mode = DELETE')
      count = snapshot.prepare('SELECT count(*) AS n FROM assets').get().n
    } finally { snapshot.close() }
    fs.chmodSync(stage, 0o600)
    fs.renameSync(stage, target)
    return count
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

module.exports = { saveSnapshot }
