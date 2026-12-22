'use strict'

const { ipcMain, dialog, app, shell } = require('electron')
const path = require('path')
const { saveSnapshot } = require('./backup')
const db = require('./db')
const excel = require('./excel')
const jamf = require('./jamf')
const intune = require('./intune')

function registerHandlers(getWin) {
  const win = () => getWin()

  const routes = {
    meta: () => ({
      statuses: db.STATUSES,
      types: db.TYPES,
      managementSystems: db.MANAGEMENT_SYSTEMS,
      today: db.today(),
      version: app.getVersion(),
      dbPath: path.join(app.getPath('userData'), 'asset-tracker.db')
    }),

    listAssets: (f) => db.listAssets(f || {}),
    listFacets: () => db.listFacets(),
    downloadActivity: () => db.downloadActivity(),
    counts: (filters) => db.counts(filters || {}),
    getAsset: (id) => db.getAsset(id),

    createAsset: (data) => ({ id: db.createAsset(data) }),
    saveAssetEdit: data => db.saveAssetEdit(data),

    assign: ({ id, data }) => { db.assign(id, data); return { ok: true } },
    returnAsset: ({ id, data }) => { db.returnAsset(id, data); return { ok: true } },
    changeStatus: ({ id, status, data }) => { db.changeStatus(id, status, data); return { ok: true } },
    returnToStock: ({ id, data }) => { db.returnToStock(id, data); return { ok: true } },

    jamfOverview: () => jamf.getOverview(),
    intuneReview: () => intune.review(),
    syncIntune: () => intune.sync(),
    importIntune: data => intune.confirm(data),
    closeIntuneNotification: data => intune.closeNotification(data),
    listJamfNotifications: (filters) => jamf.listNotifications(filters || {}),
    getJamfNotification: (id) => jamf.getNotification(id),
    closeJamfNotification: ({ id, reason }) => jamf.closeNotification(id, reason, db.getActor()),
    syncJamf: () => jamf.runConfiguredSync(db.getActor()),
    jamfManagerSummary: () => jamf.getManagerSummary(),
    previewJamfOnlyImport: () => db.previewJamfOnlyImport(),
    confirmJamfOnlyImport: (rows) => db.confirmJamfOnlyImport(rows),
    createJamfOnlyAsset: ({ notificationId, data }) => db.createJamfOnlyAsset(notificationId, data),

    downloadTemplate: async () => {
      const { canceled, filePath } = await dialog.showSaveDialog(win(), {
        title: 'Save import template',
        defaultPath: 'asset-import-template.xlsx',
        filters: [{ name: 'Excel', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { canceled: true }
      excel.writeTemplate(filePath)
      shell.showItemInFolder(filePath)
      return { filePath }
    },

    pickImportFile: async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(win(), {
        title: 'Choose Excel file to import',
        properties: ['openFile'],
        filters: [{ name: 'Excel', extensions: ['xlsx', 'xls', 'csv'] }]
      })
      if (canceled || !filePaths.length) return { canceled: true }
      return { filePath: filePaths[0], preview: excel.previewImport(filePaths[0]) }
    },

    confirmImport: (rows) => excel.confirmImport(rows),

    downloadAssignedTemplate: async () => {
      const { canceled, filePath } = await dialog.showSaveDialog(win(), {
        title: 'Save assigned-devices template',
        defaultPath: 'assigned-devices-with-details-template.xlsx',
        filters: [{ name: 'Excel', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { canceled: true }
      excel.writeAssignedTemplate(filePath)
      shell.showItemInFolder(filePath)
      return { filePath }
    },

    pickAssignedImportFile: async (payload) => {
      const opts = payload && typeof payload === 'object' ? payload : { primaryType: payload }
      const { canceled, filePaths } = await dialog.showOpenDialog(win(), {
        title: 'Choose assigned-devices Excel file',
        properties: ['openFile'],
        filters: [{ name: 'Excel', extensions: ['xlsx', 'xls', 'csv'] }]
      })
      if (canceled || !filePaths.length) return { canceled: true }
      return {
        filePath: filePaths[0],
        preview: excel.previewAssignedImport(filePaths[0], opts.primaryType, opts.additionalType)
      }
    },

    confirmAssignedImport: (rows) => excel.confirmAssignedImport(rows),

    exportRegister: async (filters) => {
      const { canceled, filePath } = await dialog.showSaveDialog(win(), {
        title: 'Export asset register',
        defaultPath: `asset-register-${db.today()}.xlsx`,
        filters: [{ name: 'Excel', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { canceled: true }
      const res = excel.exportRegister(filePath, filters || {})
      db.recordDownload('Asset register', res.count)
      shell.showItemInFolder(filePath)
      return { filePath, ...res }
    },

    exportHistory: async () => {
      const { canceled, filePath } = await dialog.showSaveDialog(win(), {
        title: 'Export assignment history',
        defaultPath: `assignment-history-${db.today()}.xlsx`,
        filters: [{ name: 'Excel', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { canceled: true }
      const res = excel.exportHistory(filePath)
      db.recordDownload('Assignment history', res.count)
      shell.showItemInFolder(filePath)
      return { filePath, ...res }
    },

    backup: async () => {
      const { canceled, filePath } = await dialog.showSaveDialog(win(), {
        title: 'Back up database',
        defaultPath: `assetflow-backup-${db.today()}.db`,
        filters: [{ name: 'Database', extensions: ['db'] }]
      })
      if (canceled || !filePath) return { canceled: true }
      const count = await saveSnapshot(db._db().name, filePath)
      db.recordDownload('Database backup', count)
      shell.showItemInFolder(filePath)
      return { filePath }
    }
  }

  ipcMain.handle('api', async (_evt, { name, payload }) => {
    const fn = routes[name]
    if (!fn) return { error: `Unknown action: ${name}` }
    try {
      const data = await fn(payload)
      return { data }
    } catch (e) {
      return { error: e.message || String(e) }
    }
  })
}

module.exports = { registerHandlers }
