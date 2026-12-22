'use strict'

const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { URL } = require('url')
const { pipeline } = require('node:stream/promises')
const { saveSnapshot } = require('../electron/backup')
const db = require('../electron/db')
const excel = require('../electron/excel')
const jamf = require('../electron/jamf')
const intune = require('../electron/intune')
const pkg = require('../package.json')

const ROOT = path.join(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const PORT = Number(process.env.ASSETFLOW_WEB_PORT || process.env.PORT || 4173)
const HOST = process.env.ASSETFLOW_WEB_HOST || '127.0.0.1'

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  return {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.json': 'application/json; charset=utf-8'
  }[ext] || 'application/octet-stream'
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message })
}

function readBody(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new Error('Uploaded data is too large.'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req) {
  const body = await readBody(req, 5 * 1024 * 1024)
  if (!body.length) return {}
  return JSON.parse(body.toString('utf8'))
}

function bufferSplit(buffer, separator) {
  const parts = []
  let start = 0
  let index = buffer.indexOf(separator, start)
  while (index !== -1) {
    parts.push(buffer.subarray(start, index))
    start = index + separator.length
    index = buffer.indexOf(separator, start)
  }
  parts.push(buffer.subarray(start))
  return parts
}

async function readMultipartFile(req) {
  const type = req.headers['content-type'] || ''
  const match = type.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
  if (!match) throw new Error('Missing multipart boundary.')

  const boundary = Buffer.from(`--${match[1] || match[2]}`)
  const body = await readBody(req)
  const parts = bufferSplit(body, boundary)

  for (let part of parts) {
    if (part.length < 8) continue
    if (part.subarray(0, 2).equals(Buffer.from('\r\n'))) part = part.subarray(2)
    if (part.subarray(part.length - 2).equals(Buffer.from('--'))) part = part.subarray(0, part.length - 2)
    if (part.subarray(part.length - 2).equals(Buffer.from('\r\n'))) part = part.subarray(0, part.length - 2)

    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'))
    if (headerEnd === -1) continue
    const headers = part.subarray(0, headerEnd).toString('utf8')
    const disposition = headers.match(/content-disposition:[^\r\n]+/i)?.[0] || ''
    const name = disposition.match(/name="([^"]+)"/i)?.[1]
    const filename = disposition.match(/filename="([^"]*)"/i)?.[1]
    if (name !== 'file' || !filename) continue

    const data = part.subarray(headerEnd + 4)
    const ext = path.extname(filename).toLowerCase() || '.xlsx'
    const tempPath = path.join(os.tmpdir(), `assetflow-import-${Date.now()}-${Math.random().toString(16).slice(2)}${ext}`)
    fs.writeFileSync(tempPath, data)
    return { filename, tempPath }
  }

  throw new Error('No file was uploaded.')
}

function attachmentName(name) {
  return String(name).replace(/["\r\n]/g, '')
}

async function sendDownload(res, filePath, filename, mime, extraHeaders = {}) {
  const headers = {
    'Content-Type': mime || contentType(filePath),
    'Content-Disposition': `attachment; filename="${attachmentName(filename)}"`,
    ...extraHeaders
  }
  res.writeHead(200, headers)
  try { await pipeline(fs.createReadStream(filePath), res) }
  finally { fs.rmSync(filePath, {force:true}) }
}

function tempFile(name) {
  return path.join(os.tmpdir(), `assetflow-${Date.now()}-${Math.random().toString(16).slice(2)}-${name}`)
}

function logOnDelivery(res, kind, count) {
  const actor = db.getActor()
  res.once('finish', () => db.withActor(actor, () => {
    try { db.recordDownload(kind, count) }
    catch (err) { console.error('Could not record download activity:', err.message) }
  }))
}

async function handleUpload(req, res, assigned) {
  let upload
  try {
    upload = await readMultipartFile(req)
    const query = new URL(req.url, `http://${req.headers.host}`)
    const preview = assigned
      ? excel.previewAssignedImport(
        upload.tempPath,
        query.searchParams.get('primaryType') || 'Windows Laptop',
        query.searchParams.get('additionalType') || 'Windows Desktop'
      )
      : excel.previewImport(upload.tempPath)
    sendJson(res, 200, { data: { fileName: upload.filename, preview } })
  } catch (err) {
    sendError(res, 400, err.message || String(err))
  } finally {
    if (upload?.tempPath) {
      try { fs.unlinkSync(upload.tempPath) } catch (_err) {}
    }
  }
}

async function handleApi(req, res) {
  const payload = await readJson(req)
  const name = payload.name
  const p = payload.payload
  const routes = {
    meta: () => ({
      statuses: db.STATUSES,
      types: db.TYPES,
      managementSystems: db.MANAGEMENT_SYSTEMS,
      today: db.today(),
      version: pkg.version,
      mode: 'web',
      dbPath: db._db().name
    }),
    listAssets: () => db.listAssets(p || {}),
    listFacets: () => db.listFacets(),
    downloadActivity: () => db.downloadActivity(),
    counts: () => db.counts(p || {}),
    getAsset: () => db.getAsset(p),
    createAsset: () => ({ id: db.createAsset(p) }),
    saveAssetEdit: () => db.saveAssetEdit(p),
    assign: () => { db.assign(p.id, p.data); return { ok: true } },
    returnAsset: () => { db.returnAsset(p.id, p.data); return { ok: true } },
    changeStatus: () => { db.changeStatus(p.id, p.status, p.data); return { ok: true } },
    returnToStock: () => { db.returnToStock(p.id, p.data); return { ok: true } },
    jamfOverview: () => jamf.getOverview(),
    intuneReview: () => intune.review(),
    syncIntune: () => intune.sync(),
    importIntune: () => intune.confirm(p),
    closeIntuneNotification: () => intune.closeNotification(p),
    listJamfNotifications: () => jamf.listNotifications(p || {}),
    getJamfNotification: () => jamf.getNotification(p),
    closeJamfNotification: () => jamf.closeNotification(p.id, p.reason, db.getActor()),
    syncJamf: () => jamf.runConfiguredSync(db.getActor()),
    jamfManagerSummary: () => jamf.getManagerSummary(),
    previewJamfOnlyImport: () => db.previewJamfOnlyImport(),
    confirmJamfOnlyImport: () => db.confirmJamfOnlyImport(p),
    createJamfOnlyAsset: () => db.createJamfOnlyAsset(p.notificationId, p.data),
    confirmImport: () => excel.confirmImport(p),
    confirmAssignedImport: () => excel.confirmAssignedImport(p)
  }

  if (!routes[name]) {
    sendError(res, 404, `Unknown action: ${name}`)
    return
  }
  const data = await routes[name]()
  sendJson(res, 200, { data })
}

async function handleDownload(req, res, pathname) {
  if (pathname === '/api/download-template') {
    const out = tempFile('asset-import-template.xlsx')
    excel.writeTemplate(out)
    await sendDownload(res, out, 'asset-import-template.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    return
  }

  if (pathname === '/api/download-assigned-template') {
    const out = tempFile('assigned-devices-with-details-template.xlsx')
    excel.writeAssignedTemplate(out)
    await sendDownload(res, out, 'assigned-devices-with-details-template.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    return
  }

  if (pathname === '/api/export-register') {
    const body = req.method === 'POST' ? await readJson(req) : {}
    const out = tempFile(`asset-register-${db.today()}.xlsx`)
    const result = excel.exportRegister(out, body.filters || {})
    logOnDelivery(res, 'Asset register', result.count)
    await sendDownload(
      res,
      out,
      `asset-register-${db.today()}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      { 'X-AssetFlow-Count': String(result.count || 0) }
    )
    return
  }

  if (pathname === '/api/export-history') {
    const out = tempFile(`assignment-history-${db.today()}.xlsx`)
    const result = excel.exportHistory(out)
    logOnDelivery(res, 'Assignment history', result.count)
    await sendDownload(
      res,
      out,
      `assignment-history-${db.today()}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      { 'X-AssetFlow-Count': String(result.count || 0) }
    )
    return
  }

  if (pathname === '/api/backup') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assetflow-backup-'))
    const file = path.join(dir, 'snapshot.db')
    try {
      const count = await saveSnapshot(db._db().name, file)
      if (res.destroyed) return
      logOnDelivery(res, 'Database backup', count)
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="assetflow-backup-${db.today()}.db"`,
        'Content-Length': fs.statSync(file).size,
        'Cache-Control': 'no-store'
      })
      await pipeline(fs.createReadStream(file), res)
    } catch (err) {
      if (!res.headersSent && !res.destroyed) throw err
      res.destroy()
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    return
  }

  sendError(res, 404, 'Unknown download.')
}

function serveStatic(req, res, pathname) {
  const safe = decodeURIComponent(pathname).replace(/^\/+/, '')
  const candidate = path.normalize(path.join(DIST, safe || 'index.html'))
  if (!candidate.startsWith(DIST)) {
    sendError(res, 403, 'Forbidden')
    return
  }

  const filePath = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    ? candidate
    : path.join(DIST, 'index.html')

  res.writeHead(200, { 'Content-Type': contentType(filePath) })
  fs.createReadStream(filePath).pipe(res)
}

function createServer(resolveActor = () => db.getActor()) {
  return http.createServer((req, res) => {
    const actor = resolveActor(req)
    if (!actor) return sendError(res, 401, 'Sign-in required.')
    return db.withActor(actor, async () => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`)
      const pathname = url.pathname

      if (req.method === 'POST' && pathname === '/api') {
        await handleApi(req, res)
        return
      }
      if (req.method === 'POST' && pathname === '/api/import-preview') {
        await handleUpload(req, res, false)
        return
      }
      if (req.method === 'POST' && pathname === '/api/assigned-import-preview') {
        await handleUpload(req, res, true)
        return
      }
      if ((req.method === 'GET' || req.method === 'POST') && pathname.startsWith('/api/')) {
        await handleDownload(req, res, pathname)
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(req, res, pathname)
        return
      }
      sendError(res, 405, 'Method not allowed')
    } catch (err) {
      if (!res.headersSent && !res.destroyed) sendError(res, 500, err.message || String(err))
    }
    })
  })
}

module.exports = { createServer, DIST, HOST, PORT }
