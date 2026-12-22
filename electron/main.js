'use strict'

const { app, BrowserWindow } = require('electron')
const path = require('path')
const fs = require('fs')
const db = require('./db')
const { DB_FILE, resolveDataPath } = require('./dataPath')
const { registerHandlers } = require('./handlers')

let win = null
const APP_TITLE = 'AssetFlow'

function createWindow() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '..', 'build', 'icon.png')

  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: APP_TITLE,
    backgroundColor: '#f6f8fb',
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  if (!app.isPackaged) {
    win.loadURL('http://localhost:5173')
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }
}

app.whenReady().then(() => {
  app.setName(APP_TITLE)
  // Keep branded updates attached to the existing local database, even if an
  // earlier build used a different Electron app folder name.
  const dataPath = resolveDataPath(app.getPath('appData'))
  fs.mkdirSync(dataPath, { recursive: true })
  app.setPath('userData', dataPath)
  // The database lives in the per-user app data folder. "Back up" copies this file.
  const dbPath = path.join(app.getPath('userData'), DB_FILE)
  db.init(dbPath)
  require('./dailySchedule').start(app)
  registerHandlers(() => win)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
