// Wrapper around either the Electron preload bridge or the local web API. Every
// call returns unwrapped data or throws with the backend's error message.
const raw = window.api

async function unwrap(promise) {
  const res = await promise
  if (res && res.error) throw new Error(res.error)
  return res ? res.data : undefined
}

async function callWeb(name, payload) {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, payload })
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.error) throw new Error(body.error || `Request failed (${res.status})`)
  return body.data
}

function pickBrowserFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    input.onchange = () => {
      const file = input.files && input.files[0]
      input.remove()
      resolve(file || null)
    }
    document.body.appendChild(input)
    input.click()
  })
}

async function uploadPreview(url, file) {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch(url, { method: 'POST', body: form })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.error) throw new Error(body.error || `Upload failed (${res.status})`)
  return body.data
}

async function browserDownload(url, options = {}, fallbackName = 'download') {
  const res = await fetch(url, options)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error || `Download failed (${res.status})`)
  }

  const blob = await res.blob()
  const header = res.headers.get('Content-Disposition') || ''
  const filename = header.match(/filename="([^"]+)"/i)?.[1] || fallbackName
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(href)

  const count = Number(res.headers.get('X-AssetFlow-Count'))
  return { filePath: filename, count: Number.isFinite(count) ? count : undefined }
}

const electronApi = raw && {
  meta: () => unwrap(raw.meta()),
  listAssets: (f) => unwrap(raw.listAssets(f)),
  listFacets: () => unwrap(raw.listFacets()),
  downloadActivity: () => unwrap(raw.downloadActivity()),
  counts: (f) => unwrap(raw.counts(f)),
  getAsset: (id) => unwrap(raw.getAsset(id)),
  createAsset: (d) => unwrap(raw.createAsset(d)),
  saveAssetEdit: data => unwrap(raw.saveAssetEdit(data)),
  assign: (id, d) => unwrap(raw.assign(id, d)),
  returnAsset: (id, d) => unwrap(raw.returnAsset(id, d)),
  changeStatus: (id, s, d) => unwrap(raw.changeStatus(id, s, d)),
  returnToStock: (id, d) => unwrap(raw.returnToStock(id, d)),
  jamfOverview: () => unwrap(raw.jamfOverview()),
  intuneReview: () => unwrap(raw.intuneReview()),
  syncIntune: () => unwrap(raw.syncIntune()),
  importIntune: data => unwrap(raw.importIntune(data)),
  closeIntuneNotification: data => unwrap(raw.closeIntuneNotification(data)),
  listJamfNotifications: (f) => unwrap(raw.listJamfNotifications(f)),
  getJamfNotification: (id) => unwrap(raw.getJamfNotification(id)),
  closeJamfNotification: (id, reason) => unwrap(raw.closeJamfNotification(id, reason)),
  syncJamf: () => unwrap(raw.syncJamf()),
  jamfManagerSummary: () => unwrap(raw.jamfManagerSummary()),
  previewJamfOnlyImport: () => unwrap(raw.previewJamfOnlyImport()),
  confirmJamfOnlyImport: (rows) => unwrap(raw.confirmJamfOnlyImport(rows)),
  createJamfOnlyAsset: (notificationId, d) => unwrap(raw.createJamfOnlyAsset(notificationId, d)),
  downloadTemplate: () => unwrap(raw.downloadTemplate()),
  pickImportFile: () => unwrap(raw.pickImportFile()),
  confirmImport: (rows) => unwrap(raw.confirmImport(rows)),
  downloadAssignedTemplate: () => unwrap(raw.downloadAssignedTemplate()),
  pickAssignedImportFile: (primaryType, additionalType) => unwrap(raw.pickAssignedImportFile(primaryType, additionalType)),
  confirmAssignedImport: (rows) => unwrap(raw.confirmAssignedImport(rows)),
  exportRegister: (f) => unwrap(raw.exportRegister(f)),
  exportHistory: () => unwrap(raw.exportHistory()),
  backup: () => unwrap(raw.backup())
}

const webApi = {
  meta: () => callWeb('meta'),
  listAssets: (f) => callWeb('listAssets', f),
  listFacets: () => callWeb('listFacets'),
  downloadActivity: () => callWeb('downloadActivity'),
  counts: (f) => callWeb('counts', f),
  getAsset: (id) => callWeb('getAsset', id),
  createAsset: (d) => callWeb('createAsset', d),
  saveAssetEdit: data => callWeb('saveAssetEdit', data),
  assign: (id, d) => callWeb('assign', { id, data: d }),
  returnAsset: (id, d) => callWeb('returnAsset', { id, data: d }),
  changeStatus: (id, s, d) => callWeb('changeStatus', { id, status: s, data: d }),
  returnToStock: (id, d) => callWeb('returnToStock', { id, data: d }),
  jamfOverview: () => callWeb('jamfOverview'),
  intuneReview: () => callWeb('intuneReview'),
  syncIntune: () => callWeb('syncIntune'),
  importIntune: data => callWeb('importIntune', data),
  closeIntuneNotification: data => callWeb('closeIntuneNotification', data),
  listJamfNotifications: (f) => callWeb('listJamfNotifications', f),
  getJamfNotification: (id) => callWeb('getJamfNotification', id),
  closeJamfNotification: (id, reason) => callWeb('closeJamfNotification', { id, reason }),
  syncJamf: () => callWeb('syncJamf'),
  jamfManagerSummary: () => callWeb('jamfManagerSummary'),
  previewJamfOnlyImport: () => callWeb('previewJamfOnlyImport'),
  confirmJamfOnlyImport: (rows) => callWeb('confirmJamfOnlyImport', rows),
  createJamfOnlyAsset: (notificationId, data) => callWeb('createJamfOnlyAsset', { notificationId, data }),
  downloadTemplate: () => browserDownload('/api/download-template', {}, 'asset-import-template.xlsx'),
  pickImportFile: async () => {
    const file = await pickBrowserFile('.xlsx,.xls,.csv')
    if (!file) return { canceled: true }
    return uploadPreview('/api/import-preview', file)
  },
  confirmImport: (rows) => callWeb('confirmImport', rows),
  downloadAssignedTemplate: () => browserDownload('/api/download-assigned-template', {}, 'assigned-devices-with-details-template.xlsx'),
  pickAssignedImportFile: async (primaryType, additionalType) => {
    const file = await pickBrowserFile('.xlsx,.xls,.csv')
    if (!file) return { canceled: true }
    const params = new URLSearchParams({ primaryType, additionalType })
    return uploadPreview(`/api/assigned-import-preview?${params}`, file)
  },
  confirmAssignedImport: (rows) => callWeb('confirmAssignedImport', rows),
  exportRegister: (filters) => browserDownload('/api/export-register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filters })
  }, 'asset-register.xlsx'),
  exportHistory: () => browserDownload('/api/export-history', {}, 'assignment-history.xlsx'),
  backup: () => browserDownload('/api/backup', {}, 'assetflow-backup.db')
}

export const api = electronApi || webApi

export const STATUS_COLORS = {
  'In stock':    { bg: '#E1F5EE', fg: '#085041' },
  'Assigned':    { bg: '#E6F1FB', fg: '#0C447C' },
  'In repair':   { bg: '#FAEEDA', fg: '#633806' },
  'Lost/stolen': { bg: '#FCEBEB', fg: '#791F1F' },
  'Retired':     { bg: '#F1EFE8', fg: '#444441' }
}
