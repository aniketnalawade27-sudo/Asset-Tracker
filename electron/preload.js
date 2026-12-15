'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// Thin, explicit bridge. The renderer calls window.api.<name>(...) and gets a
// promise back; everything proxies to a single IPC channel keyed by name.
const call = (name, payload) => ipcRenderer.invoke('api', { name, payload })

contextBridge.exposeInMainWorld('api', {
  meta: () => call('meta'),

  listAssets: (filters) => call('listAssets', filters),
  listFacets: () => call('listFacets'),
  counts: (filters) => call('counts', filters),
  getAsset: (id) => call('getAsset', id),

  createAsset: (data) => call('createAsset', data),
  editAsset: (id, fields, reason) => call('editAsset', { id, fields, reason }),
  editCurrentAssignment: (id, data, reason) => call('editCurrentAssignment', { id, data, reason }),

  assign: (id, data) => call('assign', { id, data }),
  returnAsset: (id, data) => call('returnAsset', { id, data }),
  changeStatus: (id, status, data) => call('changeStatus', { id, status, data }),
  returnToStock: (id, data) => call('returnToStock', { id, data }),

  jamfOverview: () => call('jamfOverview'),
  intuneReview: () => call('intuneReview'),
  syncIntune: () => call('syncIntune'),
  importIntune: data => call('importIntune', data),
  listJamfNotifications: (filters) => call('listJamfNotifications', filters),
  getJamfNotification: (id) => call('getJamfNotification', id),
  closeJamfNotification: (id, reason) => call('closeJamfNotification', { id, reason }),
  syncJamf: () => call('syncJamf'),
  jamfManagerSummary: () => call('jamfManagerSummary'),
  previewJamfOnlyImport: () => call('previewJamfOnlyImport'),
  confirmJamfOnlyImport: (rows) => call('confirmJamfOnlyImport', rows),
  createJamfOnlyAsset: (notificationId, data) => call('createJamfOnlyAsset', { notificationId, data }),

  downloadTemplate: () => call('downloadTemplate'),
  pickImportFile: () => call('pickImportFile'),
  confirmImport: (rows) => call('confirmImport', rows),

  downloadAssignedTemplate: () => call('downloadAssignedTemplate'),
  pickAssignedImportFile: (primaryType, additionalType) => call('pickAssignedImportFile', { primaryType, additionalType }),
  confirmAssignedImport: (rows) => call('confirmAssignedImport', rows),

  exportRegister: (filters) => call('exportRegister', filters),
  exportHistory: () => call('exportHistory'),

  backup: () => call('backup')
})
