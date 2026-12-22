'use strict'

const fs = require('fs')
const path = require('path')
const { app } = require('electron')
const { createServer, DIST, HOST, PORT } = require('./service')
const db = require('../electron/db')
const { DB_FILE, resolveDataPath } = require('../electron/dataPath')
const DATA_PATH = resolveDataPath(app.getPath('appData'))
const WEB_PROFILE_PATH = path.join(DATA_PATH, '.web-profile')

fs.mkdirSync(WEB_PROFILE_PATH, { recursive: true })
app.setPath('userData', WEB_PROFILE_PATH)
app.whenReady().then(() => {
  if (process.platform === 'darwin' && app.dock) {
    app.dock.hide()
  }

  db.init(path.join(DATA_PATH, DB_FILE))

  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('Missing dist/index.html. Run npm run build first.')
    app.exit(1)
    return
  }

  const server = createServer()
  server.listen(PORT, HOST, () => {
    require('../electron/dailySchedule').start(app)
    console.log(`AssetFlow web is running at http://${HOST}:${server.address().port}`)
    console.log(`Database: ${path.join(DATA_PATH, DB_FILE)}`)
  })
})
