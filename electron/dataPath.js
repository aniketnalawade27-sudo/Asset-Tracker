'use strict'

const path = require('path')
const fs = require('fs')
const Database = require('better-sqlite3')

const DB_FILE = 'asset-tracker.db'
const DATA_FOLDERS = [
  'AssetFlow',
  'asset-tracker',
  'Asset Tracker',
  'THG Ingenuity Asset Tracker'
]

function assetCount(dbPath) {
  try {
    const handle = new Database(dbPath, { readonly: true, fileMustExist: true })
    const tables = handle.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'assets'"
    ).get()
    const count = tables ? handle.prepare('SELECT COUNT(*) n FROM assets').get().n : 0
    handle.close()
    return count
  } catch (_err) {
    return 0
  }
}

function resolveDataPath(appDataPath) {
  const configuredPath = String(process.env.ASSETFLOW_DATA_DIR || '').trim()
  if (configuredPath) return path.resolve(configuredPath)

  const candidates = DATA_FOLDERS.map((folder) => {
    const dir = path.join(appDataPath, folder)
    const dbPath = path.join(dir, DB_FILE)
    if (!fs.existsSync(dbPath)) return null
    const stat = fs.statSync(dbPath)
    return { dir, dbPath, count: assetCount(dbPath), size: stat.size, mtime: stat.mtimeMs }
  }).filter(Boolean)

  if (candidates.length) {
    candidates.sort((a, b) =>
      (b.count - a.count) || (b.size - a.size) || (b.mtime - a.mtime)
    )
    return candidates[0].dir
  }

  return path.join(appDataPath, DATA_FOLDERS[0])
}

module.exports = { DB_FILE, DATA_FOLDERS, resolveDataPath }
