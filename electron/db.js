'use strict'

const path = require('path')
const fs = require('fs')
const os = require('os')
const childProcess = require('child_process')
const Database = require('better-sqlite3')
const jamf = require('./jamf')

// ---------------------------------------------------------------------------
// Constants — the five locked statuses. Keep this list in sync with the UI.
// ---------------------------------------------------------------------------
const STATUSES = ['In stock', 'Assigned', 'In repair', 'Lost/stolen', 'Retired']
// "Active" inventory = everything except lost/stolen and retired. Used by the
// dashboard "All" card and its default view.
const ACTIVE_STATUSES = ['In stock', 'Assigned', 'In repair']
const TYPES = ['Laptop', 'Monitor', 'Printer']
const MANAGEMENT_SYSTEMS = ['Jamf', 'Intune', 'None']

let db = null
let actor = 'admin'

function cleanActorName(name) {
  const value = String(name || '').trim()
  return value && value !== 'undefined' && value !== 'null' ? value : ''
}

function macFullName() {
  if (process.platform !== 'darwin') return ''
  try {
    return childProcess.execFileSync('/usr/bin/id', ['-F'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000
    }).trim()
  } catch (_err) {
    return ''
  }
}

function defaultActorName() {
  return cleanActorName(process.env.ASSETFLOW_AUDIT_USER) ||
    cleanActorName(macFullName()) ||
    cleanActorName(os.userInfo().username) ||
    cleanActorName(process.env.USER) ||
    cleanActorName(process.env.LOGNAME) ||
    'admin'
}

// ISO timestamp (seconds precision) and date-only helpers.
function now() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}
function today() {
  return new Date().toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Open / migrate. dbPath is supplied by the Electron main process so the file
// lives in the OS user-data folder; the same file is what "Back up" copies.
// ---------------------------------------------------------------------------
function init(dbPath, actorName) {
  actor = cleanActorName(actorName) || defaultActorName()
  const dbDir = path.dirname(dbPath)
  fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(dbDir, 0o700) } catch (_error) {}
  db = new Database(dbPath)
  try { fs.chmodSync(dbPath, 0o600) } catch (_error) {}
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  db.exec(`
    CREATE TABLE IF NOT EXISTS assets (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      serial       TEXT NOT NULL UNIQUE COLLATE NOCASE,
      type         TEXT NOT NULL DEFAULT 'Laptop',
      make_model   TEXT,
      onboard_date TEXT,
      status       TEXT NOT NULL DEFAULT 'In stock',
      assignee     TEXT,
      notes        TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assignment_history (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id      INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      assignee      TEXT NOT NULL,
      assigned_date TEXT NOT NULL,
      return_date   TEXT,
      notes         TEXT,
      created_at    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id  INTEGER,
      serial    TEXT,
      actor     TEXT NOT NULL,
      action    TEXT NOT NULL,
      field     TEXT,
      old_value TEXT,
      new_value TEXT,
      at        TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status);
    CREATE INDEX IF NOT EXISTS idx_assets_type   ON assets(type);
    CREATE INDEX IF NOT EXISTS idx_hist_asset    ON assignment_history(asset_id);
    CREATE INDEX IF NOT EXISTS idx_audit_asset   ON audit_log(asset_id);
  `)

  migrate()
  jamf.init(db)
  return { path: dbPath }
}

// Add columns introduced after the first release, without touching existing
// data. Safe to run on every startup.
function migrate() {
  const cols = db.prepare(`PRAGMA table_info(assets)`).all().map(c => c.name)
  if (!cols.includes('city')) db.exec(`ALTER TABLE assets ADD COLUMN city TEXT`)
  if (!cols.includes('country')) db.exec(`ALTER TABLE assets ADD COLUMN country TEXT`)
  if (!cols.includes('assignee_email')) db.exec(`ALTER TABLE assets ADD COLUMN assignee_email TEXT`)
  if (!cols.includes('management_system')) {
    db.exec(`ALTER TABLE assets ADD COLUMN management_system TEXT NOT NULL DEFAULT 'None'`)
  }
  const hcols = db.prepare(`PRAGMA table_info(assignment_history)`).all().map(c => c.name)
  if (!hcols.includes('assignee_email')) db.exec(`ALTER TABLE assignment_history ADD COLUMN assignee_email TEXT`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_assets_country ON assets(country)`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_assets_city ON assets(city)`)
}

function setActor(name) {
  const next = cleanActorName(name)
  if (next) actor = next
}

function getActor() {
  return actor
}

// ---------------------------------------------------------------------------
// Audit helper. Every mutation routes through here.
// ---------------------------------------------------------------------------
const insAudit = () =>
  db.prepare(`INSERT INTO audit_log (asset_id, serial, actor, action, field, old_value, new_value, at)
              VALUES (@asset_id, @serial, @actor, @action, @field, @old_value, @new_value, @at)`)

function audit(asset_id, serial, action, field, oldV, newV) {
  insAudit().run({
    asset_id, serial, actor, action,
    field: field || null,
    old_value: oldV == null ? null : String(oldV),
    new_value: newV == null ? null : String(newV),
    at: now()
  })
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
function assetFilterClause({ search = '', status = '', type = '', model = '', country = '', city = '', management_system = '',
                             activeOnly = false } = {}) {
  const where = []
  const params = {}
  if (activeOnly) {
    where.push(`status IN ('In stock', 'Assigned', 'In repair')`)
  } else if (status) {
    where.push('status = @status'); params.status = status
  }
  if (type) { where.push('type = @type'); params.type = type }
  if (model) { where.push('make_model = @model'); params.model = model }
  if (country === '__blank__') {
    where.push(`(country IS NULL OR TRIM(country) = '')`)
  } else if (country) {
    where.push('country = @country'); params.country = country
  }
  if (city) { where.push('city = @city'); params.city = city }
  if (management_system) { where.push('management_system = @management_system'); params.management_system = management_system }
  if (search) {
    where.push('(serial LIKE @q OR assignee LIKE @q OR make_model LIKE @q OR city LIKE @q OR country LIKE @q)')
    params.q = `%${search}%`
  }
  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params }
}

function listAssets({ limit = 1000, offset = 0, ...filters } = {}) {
  const { clause, params } = assetFilterClause(filters)
  const rows = db.prepare(
    `SELECT * FROM assets ${clause} ORDER BY updated_at DESC LIMIT @limit OFFSET @offset`
  ).all({ ...params, limit, offset })
  const total = db.prepare(`SELECT COUNT(*) n FROM assets ${clause}`).get(params).n
  return { rows, total }
}

function counts({ search = '', type = '', model = '', country = '', city = '', management_system = '' } = {}) {
  const { clause, params } = assetFilterClause({ search, type, model, country, city, management_system })
  const byStatus = Object.fromEntries(STATUSES.map(s => [s, 0]))
  for (const r of db.prepare(`SELECT status, COUNT(*) n FROM assets ${clause} GROUP BY status`).all(params)) {
    byStatus[r.status] = r.n
  }
  const byType = {}
  for (const r of db.prepare(`SELECT type, COUNT(*) n FROM assets ${clause} GROUP BY type`).all(params)) {
    byType[r.type] = r.n
  }
  const total = db.prepare(`SELECT COUNT(*) n FROM assets ${clause}`).get(params).n
  const active = ACTIVE_STATUSES.reduce((s, k) => s + (byStatus[k] || 0), 0)
  return { byStatus, byType, total, active }
}

// Distinct, non-empty values — feeds the dashboard and report filter dropdowns.
function listFacets() {
  const distinct = (col) => db.prepare(
    `SELECT DISTINCT ${col} v FROM assets WHERE ${col} IS NOT NULL AND ${col} <> '' ORDER BY ${col} COLLATE NOCASE`
  ).all().map(r => r.v)
  return {
    countries: distinct('country'),
    cities: distinct('city'),
    models: distinct('make_model')
  }
}

function getAsset(id) {
  const asset = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!asset) return null
  const history = db.prepare(
    `SELECT * FROM assignment_history WHERE asset_id = ? ORDER BY assigned_date DESC, id DESC`
  ).all(id)
  const audit = db.prepare(
    `SELECT * FROM audit_log WHERE asset_id = ? ORDER BY at DESC, id DESC`
  ).all(id)
  return { asset, history, audit }
}

function previewJamfOnlyImport() {
  const importDate = today()
  const rows = db.prepare(`
    SELECT j.serial, j.model, j.user_name, j.user_email, n.id notification_id
    FROM jamf_devices j
    LEFT JOIN assets a ON a.serial = j.serial COLLATE NOCASE
    LEFT JOIN jamf_notifications n
      ON n.serial = j.serial COLLATE NOCASE
     AND n.kind = 'jamf_only' AND n.status = 'Open'
    WHERE a.id IS NULL
    ORDER BY j.serial COLLATE NOCASE
  `).all().map((device) => {
    const assignee = String(device.user_name || '').trim()
    const email = String(device.user_email || '').trim()
    const problems = []
    if (!assignee) problems.push('missing user name')
    if (!email) problems.push('missing user email')
    return {
      serial: device.serial,
      type: 'Laptop',
      management_system: 'Jamf',
      make_model: device.model || '',
      city: '',
      country: '',
      assignee,
      email,
      date: importDate,
      mode: problems.length ? 'error' : 'assign-new',
      problems,
      notification_id: device.notification_id || null,
      ok: problems.length === 0
    }
  })
  const ready = rows.filter((row) => row.mode === 'assign-new').length
  const review = rows.length - ready
  return {
    rows,
    newCount: ready,
    assignCount: 0,
    reassignCount: 0,
    updateCount: 0,
    detailUpdateCount: 0,
    unchangedCount: 0,
    errorCount: review,
    reviewCount: review,
    missingLocationCount: rows.filter((row) => !row.city || !row.country).length,
    applyCount: ready,
    errors: []
  }
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------
function createAsset({ serial, type, make_model, onboard_date, notes, city, country, management_system }) {
  serial = (serial || '').trim()
  if (!serial) throw new Error('Serial number is required.')
  type = type || 'Laptop'
  management_system = MANAGEMENT_SYSTEMS.includes(management_system) ? management_system : 'None'
  const ts = now()
  try {
    const info = db.prepare(
      `INSERT INTO assets (serial, type, make_model, onboard_date, status, assignee, notes, city, country, management_system, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'In stock', NULL, ?, ?, ?, ?, ?, ?)`
    ).run(serial, type, make_model || null, onboard_date || null, notes || null,
          (city || '').trim() || null, (country || '').trim() || null, management_system, ts, ts)
    audit(info.lastInsertRowid, serial, 'created', null, null, `${type} · ${make_model || ''}`.trim())
    return info.lastInsertRowid
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      throw new Error(`An asset with serial "${serial}" already exists.`)
    }
    throw e
  }
}

function editAsset(id, fields, reason) {
  const before = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!before) throw new Error('Asset not found.')
  const editable = ['serial', 'type', 'make_model', 'onboard_date', 'notes', 'city', 'country', 'management_system']
  const sets = []
  const params = { id }
  for (const f of editable) {
    if (f in fields && fields[f] !== before[f]) {
      const val = typeof fields[f] === 'string' ? fields[f].trim() : fields[f]
      if (f === 'management_system' && !MANAGEMENT_SYSTEMS.includes(val)) {
        throw new Error(`Unknown management system "${val}".`)
      }
      sets.push(`${f} = @${f}`)
      params[f] = val || null
    }
  }
  if (!sets.length) return
  const cleanReason = reason == null ? '' : String(reason).trim()
  if (reason !== undefined && !cleanReason) throw new Error('Please enter a reason for making these changes.')
  params.updated_at = now()
  try {
    db.prepare(`UPDATE assets SET ${sets.join(', ')}, updated_at = @updated_at WHERE id = @id`).run(params)
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      throw new Error(`Serial "${params.serial}" is already used by another asset.`)
    }
    throw e
  }
  for (const f of editable) {
    if (f in params && f !== 'updated_at') {
      audit(id, params.serial != null ? params.serial : before.serial, 'edited', f, before[f], params[f])
    }
  }
  if (cleanReason) audit(id, params.serial != null ? params.serial : before.serial, 'edit reason', 'reason', null, cleanReason)
}

function editCurrentAssignment(id, { assignee, assignee_email, assigned_date }, reason) {
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  if (a.status !== 'Assigned') throw new Error('Only assigned assets have a current assignment to edit.')
  const open = db.prepare(
    `SELECT * FROM assignment_history WHERE asset_id = ? AND return_date IS NULL ORDER BY id DESC LIMIT 1`
  ).get(id)
  if (!open) throw new Error('No open assignment history row found.')

  const nextAssignee = (assignee || '').trim()
  if (!nextAssignee) throw new Error('Assigned user name is required.')
  const nextEmail = (assignee_email || '').trim() || null
  const nextDate = assigned_date || open.assigned_date || today()
  const changes = []
  if (nextAssignee !== open.assignee) changes.push(['assignee', open.assignee, nextAssignee])
  if (nextEmail !== (open.assignee_email || null)) changes.push(['assignee_email', open.assignee_email, nextEmail])
  if (nextDate !== open.assigned_date) changes.push(['assigned_date', open.assigned_date, nextDate])
  if (!changes.length) return
  const cleanReason = reason == null ? '' : String(reason).trim()
  if (reason !== undefined && !cleanReason) throw new Error('Please enter a reason for making these changes.')

  const tx = db.transaction(() => {
    db.prepare(`UPDATE assignment_history SET assignee = ?, assignee_email = ?, assigned_date = ? WHERE id = ?`)
      .run(nextAssignee, nextEmail, nextDate, open.id)
    db.prepare(`UPDATE assets SET assignee = ?, assignee_email = ?, updated_at = ? WHERE id = ?`)
      .run(nextAssignee, nextEmail, now(), id)
    for (const [field, oldV, newV] of changes) {
      audit(id, a.serial, 'edited assignment', field, oldV, newV)
    }
    if (cleanReason) audit(id, a.serial, 'edit reason', 'reason', null, cleanReason)
    if (a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'ASSIGN',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        appUserName: nextAssignee, appUserEmail: nextEmail,
        reason: cleanReason || 'Current assignment edited', actor,
        appStatus: 'Assigned', city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Assign: only allowed from "In stock". Opens a new history row.
function assign(id, { assignee, assignee_email, assigned_date, notes }) {
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  if (a.status !== 'In stock') {
    throw new Error(`Only "In stock" assets can be assigned. This asset is "${a.status}". Return it first.`)
  }
  assignee = (assignee || '').trim()
  if (!assignee) throw new Error('Please enter who the asset is assigned to.')
  const email = (assignee_email || '').trim() || null
  const d = assigned_date || today()
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO assignment_history (asset_id, assignee, assignee_email, assigned_date, return_date, notes, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`
    ).run(id, assignee, email, d, notes || null, now())
    db.prepare(`UPDATE assets SET status = 'Assigned', assignee = ?, assignee_email = ?, updated_at = ? WHERE id = ?`)
      .run(assignee, email, now(), id)
    audit(id, a.serial, 'assigned', 'status', a.status, 'Assigned')
    audit(id, a.serial, 'assigned', 'assignee', a.assignee, assignee)
    if (a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'ASSIGN',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        appUserName: assignee, appUserEmail: email,
        reason: notes || 'Device assigned', actor,
        appStatus: 'Assigned', city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Used by the assigned-devices bulk import: assigns even when the asset is
// already assigned (closes the open assignment first — a reassignment).
function importAssign(id, { assignee, assignee_email, assigned_date, notes }) {
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  assignee = (assignee || '').trim()
  if (!assignee) throw new Error('Assignee (user name) is required.')
  if (a.status !== 'In stock' && a.status !== 'Assigned') {
    throw new Error(`Cannot assign a "${a.status}" asset via import.`)
  }
  const email = (assignee_email || '').trim() || null
  const d = assigned_date || today()
  const tx = db.transaction(() => {
    if (a.status === 'Assigned') {
      closeOpenAssignment(id, d)
      audit(id, a.serial, 'reassigned', 'assignee', a.assignee, assignee)
    } else {
      audit(id, a.serial, 'assigned', 'status', a.status, 'Assigned')
      audit(id, a.serial, 'assigned', 'assignee', a.assignee, assignee)
    }
    db.prepare(
      `INSERT INTO assignment_history (asset_id, assignee, assignee_email, assigned_date, return_date, notes, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`
    ).run(id, assignee, email, d, notes || null, now())
    db.prepare(`UPDATE assets SET status = 'Assigned', assignee = ?, assignee_email = ?, updated_at = ? WHERE id = ?`)
      .run(assignee, email, now(), id)
    if (a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'ASSIGN',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        appUserName: assignee, appUserEmail: email,
        reason: notes || (a.status === 'Assigned' ? 'Device reassigned by import' : 'Device assigned by import'), actor,
        appStatus: 'Assigned', city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Shared helper: close the currently-open assignment row (if any).
function closeOpenAssignment(id, return_date) {
  const open = db.prepare(
    `SELECT * FROM assignment_history WHERE asset_id = ? AND return_date IS NULL ORDER BY id DESC LIMIT 1`
  ).get(id)
  if (open) {
    db.prepare(`UPDATE assignment_history SET return_date = ? WHERE id = ?`)
      .run(return_date || today(), open.id)
  }
  return open
}

// Return: closes the open assignment, asset goes back to "In stock".
function returnAsset(id, { return_date, notes }) {
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  if (a.status !== 'Assigned') {
    throw new Error(`Only "Assigned" assets can be returned. This asset is "${a.status}".`)
  }
  const tx = db.transaction(() => {
    const open = closeOpenAssignment(id, return_date)
    if (open && notes) {
      const merged = open.notes ? `${open.notes} | Returned: ${notes}` : `Returned: ${notes}`
      db.prepare(`UPDATE assignment_history SET notes = ? WHERE id = ?`).run(merged, open.id)
    }
    db.prepare(`UPDATE assets SET status = 'In stock', assignee = NULL, assignee_email = NULL, updated_at = ? WHERE id = ?`)
      .run(now(), id)
    audit(id, a.serial, 'returned', 'status', a.status, 'In stock')
    audit(id, a.serial, 'returned', 'assignee', a.assignee, null)
    if (a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'REMOVE',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        reason: notes || 'Device returned to stock', actor,
        appStatus: 'In stock', city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Generic state change for In repair / Lost/stolen / Retired. Requires a note.
// Closes any open assignment first.
function changeStatus(id, newStatus, { notes, date } = {}) {
  if (!STATUSES.includes(newStatus)) throw new Error(`Unknown status "${newStatus}".`)
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  if (a.status === newStatus) throw new Error(`Asset is already "${newStatus}".`)
  // Retired -> Assigned must go through In stock; enforced because assign() only
  // accepts "In stock". Returning to In stock from any state is allowed here only
  // via the explicit "Return to stock" path below.
  if (['In repair', 'Lost/stolen', 'Retired'].includes(newStatus) && !(notes && notes.trim())) {
    throw new Error(`A note is required when marking an asset "${newStatus}".`)
  }
  const tx = db.transaction(() => {
    closeOpenAssignment(id, date)
    db.prepare(`UPDATE assets SET status = ?, assignee = NULL, assignee_email = NULL, updated_at = ? WHERE id = ?`)
      .run(newStatus, now(), id)
    audit(id, a.serial, 'status change', 'status', a.status, newStatus)
    if (notes && notes.trim()) audit(id, a.serial, 'note', 'notes', null, notes.trim())
    if (a.status === 'Assigned' && a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'REMOVE',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        reason: notes || `Status changed to ${newStatus}`, actor,
        appStatus: newStatus, city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Move something back to "In stock" (e.g. out of repair). Allowed from any
// non-stock state; this is the only door back toward "Assigned".
function returnToStock(id, { notes } = {}) {
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  if (a.status === 'In stock') throw new Error('Asset is already in stock.')
  if (a.status === 'Assigned') throw new Error('Use Return for assigned assets.')
  const tx = db.transaction(() => {
    closeOpenAssignment(id)
    db.prepare(`UPDATE assets SET status = 'In stock', assignee = NULL, assignee_email = NULL, updated_at = ? WHERE id = ?`)
      .run(now(), id)
    audit(id, a.serial, 'status change', 'status', a.status, 'In stock')
    if (notes && notes.trim()) audit(id, a.serial, 'note', 'notes', null, notes.trim())
  })
  tx()
}

function confirmJamfOnlyImport(rows) {
  const requested = Array.isArray(rows) ? rows : []
  const findAsset = db.prepare(`SELECT id FROM assets WHERE serial = ? COLLATE NOCASE`)
  const findDevice = db.prepare(`SELECT * FROM jamf_devices WHERE serial = ? COLLATE NOCASE`)
  const findNotification = db.prepare(`
    SELECT id FROM jamf_notifications
    WHERE serial = ? COLLATE NOCASE AND kind = 'jamf_only' AND status = 'Open'
    ORDER BY id DESC LIMIT 1
  `)
  const importDate = today()
  const assetNote = `Imported from Jamf inventory on ${importDate}.`
  const assignmentNote = 'Imported from Jamf; original assignment date unavailable.'
  const closeReason = 'Imported into AssetFlow from the latest Jamf inventory.'
  let created = 0
  let assigned = 0
  let review = 0
  let skipped = 0

  const applyOne = db.transaction((device) => {
    const id = createAsset({
      serial: device.serial,
      type: 'Laptop',
      management_system: 'None',
      make_model: device.model || '',
      city: '',
      country: '',
      onboard_date: '',
      notes: assetNote
    })
    importAssign(id, {
      assignee: device.user_name,
      assignee_email: device.user_email,
      assigned_date: importDate,
      notes: assignmentNote
    })
    editAsset(id, { management_system: 'Jamf' }, closeReason)
    const notification = findNotification.get(device.serial)
    if (notification) {
      db.prepare(`UPDATE jamf_notifications SET asset_id = ? WHERE id = ?`).run(id, notification.id)
      jamf.closeNotification(notification.id, closeReason, actor)
    }
  })

  for (const row of requested) {
    const serial = String(row?.serial || '').trim()
    if (!serial || row.mode !== 'assign-new') {
      if (row?.mode === 'error') review++
      else skipped++
      continue
    }
    if (findAsset.get(serial)) { skipped++; continue }
    const device = findDevice.get(serial)
    if (!device) { skipped++; continue }
    if (!String(device.user_name || '').trim() || !String(device.user_email || '').trim()) {
      review++
      continue
    }
    try {
      applyOne(device)
      created++
      assigned++
    } catch (_error) {
      skipped++
    }
  }

  return { created, assigned, review, skipped }
}

function createJamfOnlyAsset(notificationId, data = {}) {
  const notification = db.prepare(`
    SELECT * FROM jamf_notifications
    WHERE id = ? AND kind = 'jamf_only' AND status = 'Open'
  `).get(notificationId)
  if (!notification) throw new Error('This Jamf-only notification is no longer open.')

  const device = db.prepare(`SELECT * FROM jamf_devices WHERE serial = ? COLLATE NOCASE`).get(notification.serial)
  if (!device) throw new Error('This Mac is no longer present in the latest Jamf sync.')
  if (db.prepare(`SELECT id FROM assets WHERE serial = ? COLLATE NOCASE`).get(notification.serial)) {
    throw new Error('This serial already exists in AssetFlow. Refresh Jamf review and open the existing asset.')
  }

  const assignee = String(data.assignee || '').trim()
  const email = String(data.assignee_email || '').trim()
  const assignNow = Boolean(data.assign_now)
  if (assignNow && !assignee) throw new Error('User name is required.')
  if (assignNow && !email) throw new Error('User email is required.')
  const managementSystem = MANAGEMENT_SYSTEMS.includes(data.management_system)
    ? data.management_system
    : 'Jamf'
  const importDate = today()
  const closeReason = 'Reviewed and added from a Jamf-only notification.'

  const apply = db.transaction(() => {
    const id = createAsset({
      serial: notification.serial,
      type: data.type || 'Laptop',
      management_system: 'None',
      make_model: String(data.make_model || '').trim(),
      city: String(data.city || '').trim(),
      country: String(data.country || '').trim(),
      onboard_date: data.onboard_date || '',
      notes: String(data.notes || '').trim() || `Imported from Jamf inventory on ${importDate}.`
    })
    if (assignNow) {
      importAssign(id, {
        assignee,
        assignee_email: email,
        assigned_date: data.assigned_date || importDate,
        notes: String(data.assignment_notes || '').trim() || 'Imported from Jamf; original assignment date unavailable.'
      })
    }
    if (managementSystem !== 'None') {
      editAsset(id, { management_system: managementSystem }, closeReason)
    }
    db.prepare(`UPDATE jamf_notifications SET asset_id = ? WHERE id = ?`).run(id, notification.id)
    jamf.closeNotification(notification.id, closeReason, actor)
    return id
  })

  return { id: apply() }
}

module.exports = {
  STATUSES, ACTIVE_STATUSES, TYPES, MANAGEMENT_SYSTEMS, today,
  init, setActor, getActor,
  listAssets, listFacets, counts, getAsset, previewJamfOnlyImport,
  createAsset, editAsset,
  assign, importAssign, editCurrentAssignment, returnAsset, changeStatus, returnToStock,
  confirmJamfOnlyImport, createJamfOnlyAsset,
  _db: () => db
}
