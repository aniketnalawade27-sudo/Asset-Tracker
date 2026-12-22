'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createServer, DIST, HOST, PORT } = require('./service')
const { DB_FILE } = require('../electron/dataPath')
const db = require('../electron/db')

const dataDir = process.env.ASSETFLOW_DATA_DIR
if (!dataDir || !path.isAbsolute(dataDir)) throw new Error('Set ASSETFLOW_DATA_DIR to an absolute writable directory.')
fs.accessSync(path.join(DIST, 'index.html'), fs.constants.R_OK)
process.umask(0o077)
db.init(path.join(dataDir, DB_FILE))
const server = createServer()
let stopSchedule
server.listen(PORT, HOST, () => {
  stopSchedule = require('../electron/dailySchedule').start()
  console.log(`AssetFlow listening on ${HOST}:${server.address().port}`)
})
function shutdown() {
  stopSchedule?.()
  server.close(() => { db._db().close(); process.exit(0) })
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
