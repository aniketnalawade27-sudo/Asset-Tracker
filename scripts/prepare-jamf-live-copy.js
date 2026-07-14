'use strict'

const { app } = require('electron')
const fs = require('fs')
const path = require('path')
const Database = require('better-sqlite3')
const db = require('../electron/db')
const { DB_FILE, resolveDataPath } = require('../electron/dataPath')

const ROOT = path.join(__dirname, '..')
const COPY_DIR = path.join(ROOT, '.dev-data', 'live-current')
const COPY_PATH = path.join(COPY_DIR, DB_FILE)

app.whenReady().then(async () => {
  let source
  try {
    const sourceDir = resolveDataPath(app.getPath('appData'))
    const sourcePath = path.join(sourceDir, DB_FILE)
    if (!fs.existsSync(sourcePath)) throw new Error('The current AssetFlow database was not found.')
    if (fs.existsSync(COPY_PATH)) {
      throw new Error('A protected Jamf test copy already exists. It was not overwritten.')
    }

    fs.mkdirSync(COPY_DIR, { recursive: true, mode: 0o700 })
    fs.chmodSync(COPY_DIR, 0o700)
    source = new Database(sourcePath, { readonly: true, fileMustExist: true })
    const sourceCount = source.prepare('SELECT COUNT(*) count FROM assets').get().count
    await source.backup(COPY_PATH)
    source.close()
    source = null

    fs.chmodSync(COPY_PATH, 0o600)
    db.init(COPY_PATH, 'Jamf Live Test Engineer')
    db._db().pragma('wal_checkpoint(TRUNCATE)')
    const copyCount = db._db().prepare('SELECT COUNT(*) count FROM assets').get().count

    console.log(JSON.stringify({
      sourceOpenedReadOnly: true,
      sourceAssetCount: sourceCount,
      copiedAssetCount: copyCount,
      protectedCopy: COPY_PATH
    }, null, 2))
    app.exit(0)
  } catch (error) {
    try { source?.close() } catch (_closeError) {}
    console.error(error.message || String(error))
    app.exit(1)
  }
})
