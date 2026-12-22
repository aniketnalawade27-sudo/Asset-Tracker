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
const TYPES = ['MacBook', 'Windows Laptop', 'Windows VM', 'Windows Desktop']
const MANAGEMENT_SYSTEMS = ['Jamf', 'Intune', 'None']

let db = null
let actor = 'admin'
const requestActor = new (require('node:async_hooks').AsyncLocalStorage)()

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
      type         TEXT NOT NULL DEFAULT 'Windows Laptop',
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

    CREATE TABLE IF NOT EXISTS download_activity (
      id INTEGER PRIMARY KEY, actor TEXT NOT NULL, kind TEXT NOT NULL,
      record_count INTEGER NOT NULL, at TEXT NOT NULL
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
  for (const [name, event] of [['insert','INSERT'], ['update','UPDATE OF status,assignee,assignee_email']]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS require_assignee_on_${name} BEFORE ${event} ON assets
      WHEN NEW.status='Assigned' AND trim(coalesce(NEW.assignee,''))='' AND trim(coalesce(NEW.assignee_email,''))=''
      BEGIN SELECT RAISE(ABORT,'Assigned devices must have a user name or email.'); END`)
  }
  if (!cols.includes('management_system')) {
    db.exec(`ALTER TABLE assets ADD COLUMN management_system TEXT NOT NULL DEFAULT 'None'`)
  }
  if (!cols.includes('edit_revision')) db.exec('ALTER TABLE assets ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 0')
  // Includes edits made through imports and lifecycle actions, even within the same second.
  db.exec(`CREATE TRIGGER IF NOT EXISTS bump_asset_edit_revision
    AFTER UPDATE ON assets WHEN NEW.edit_revision = OLD.edit_revision
    BEGIN UPDATE assets SET edit_revision = OLD.edit_revision + 1 WHERE id = NEW.id; END`)
  const hcols = db.prepare(`PRAGMA table_info(assignment_history)`).all().map(c => c.name)
  if (!hcols.includes('assignee_email')) db.exec(`ALTER TABLE assignment_history ADD COLUMN assignee_email TEXT`)
  if (!hcols.includes('date_source')) db.transaction(() => {
    db.exec(`ALTER TABLE assignment_history ADD COLUMN date_source TEXT NOT NULL DEFAULT 'Unknown'
      CHECK(date_source IN ('Unknown','Import date','Recorded handover date'))`)
    // Only the bulk Jamf action has an unambiguous historical import marker.
    // Individually reviewed imports could supply a handover date with identical notes.
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='jamf_notifications'").get()) {
      db.exec(`UPDATE assignment_history AS h SET date_source='Import date'
        WHERE h.notes LIKE 'Imported from Jamf; original assignment date unavailable.%'
        AND h.assigned_date=substr(h.created_at,1,10)
        AND h.id=(SELECT min(first.id) FROM assignment_history first WHERE first.asset_id=h.asset_id)
        AND EXISTS (SELECT 1 FROM jamf_notifications n WHERE n.asset_id=h.asset_id AND n.kind='jamf_only'
          AND n.close_reason='Imported into AssetFlow from the latest Jamf inventory.' AND n.closed_at=h.created_at)
        AND NOT EXISTS (SELECT 1 FROM audit_log l WHERE l.asset_id=h.asset_id AND l.field='assigned_date')`)
    }
  }).immediate()
  db.exec(`CREATE INDEX IF NOT EXISTS idx_assets_country ON assets(country)`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_assets_city ON assets(city)`)
  db.transaction(() => {
    const legacy = db.prepare("SELECT * FROM assets WHERE status = 'Needs review'").all()
    for (const a of legacy) {
      const name = (a.assignee || '').trim()
      const email = (a.assignee_email || '').trim()
      const status = name || email ? 'Assigned' : 'In stock'
      const ts = now()
      db.prepare('UPDATE assets SET status=?, assignee=?, assignee_email=?, updated_at=? WHERE id=?')
        .run(status, name || null, email || null, ts, a.id)
      if (status === 'Assigned') {
        db.prepare(`INSERT INTO assignment_history (asset_id,assignee,assignee_email,assigned_date,created_at,notes,date_source)
          SELECT ?,?,?,?,?,?,'Import date' WHERE NOT EXISTS (SELECT 1 FROM assignment_history WHERE asset_id=? AND return_date IS NULL)`)
          .run(a.id, name, email || null, a.created_at.slice(0, 10), ts, 'Assignment recorded from original import; actual assignment date unavailable.', a.id)
      }
      audit(a.id, a.serial, 'corrected inventory status from recorded assignee', 'status', a.status, status)
    }
  }).immediate()
  // Only legacy types qualify, so later manual VM and desktop choices survive restarts.
  db.transaction(() => {
    const legacy = db.prepare(`
      SELECT id, serial, type, management_system FROM assets
      WHERE management_system IN ('Jamf', 'Intune')
        AND type NOT IN (${TYPES.map(() => '?').join(', ')})
    `).all(...TYPES)
    const update = db.prepare('UPDATE assets SET type = ?, updated_at = ? WHERE id = ?')
    const changedAt = now()
    for (const asset of legacy) {
      const type = asset.management_system === 'Jamf' ? 'MacBook' : 'Windows Laptop'
      update.run(type, changedAt, asset.id)
      audit(asset.id, asset.serial, 'classified by management system', 'type', asset.type, type)
    }
  }).immediate()
}

function setActor(name) {
  const next = cleanActorName(name)
  if (next) actor = next
}

function getActor() {
  return requestActor.getStore() || actor
}

function recordDownload(kind, count) {
  db.prepare('INSERT INTO download_activity(actor,kind,record_count,at) VALUES (?,?,?,?)')
    .run(getActor(), kind, count, now())
}

function downloadActivity() {
  return db.prepare('SELECT * FROM download_activity ORDER BY id DESC LIMIT 100').all()
}

// ---------------------------------------------------------------------------
// Audit helper. Every mutation routes through here.
// ---------------------------------------------------------------------------
const insAudit = () =>
  db.prepare(`INSERT INTO audit_log (asset_id, serial, actor, action, field, old_value, new_value, at)
              VALUES (@asset_id, @serial, @actor, @action, @field, @old_value, @new_value, @at)`)

function audit(asset_id, serial, action, field, oldV, newV) {
  insAudit().run({
    asset_id, serial, actor: getActor(), action,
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

function registerRows(filters = {}) {
  const { clause, params } = assetFilterClause(filters)
  return db.prepare(`
    SELECT a.*, h.assigned_date, h.date_source FROM (SELECT * FROM assets ${clause}) a
    LEFT JOIN assignment_history h ON a.status='Assigned' AND h.id=(
      SELECT id FROM assignment_history WHERE asset_id=a.id AND return_date IS NULL ORDER BY id DESC LIMIT 1
    ) ORDER BY a.updated_at DESC
  `).all(params)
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

function jamfImportAssignment(device) {
  const assignee = String(device.user_name || '').trim()
  const email = String(device.user_email || '').trim()
  return { assignee, email, mode: assignee || email ? 'assign-new' : 'stock-new' }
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
    const assignment = jamfImportAssignment(device)
    return {
      serial: device.serial,
      type: 'MacBook',
      management_system: 'Jamf',
      make_model: device.model || '',
      city: '',
      country: '',
      ...assignment,
      date: assignment.mode === 'assign-new' ? importDate : '',
      problems: [],
      notification_id: device.notification_id || null,
      ok: true
    }
  })
  const assigned = rows.filter((row) => row.mode === 'assign-new').length
  return {
    rows,
    newCount: rows.length,
    assignCount: assigned,
    stockCount: rows.length - assigned,
    reassignCount: 0,
    updateCount: 0,
    detailUpdateCount: 0,
    unchangedCount: 0,
    errorCount: 0,
    reviewCount: 0,
    missingLocationCount: rows.filter((row) => !row.city || !row.country).length,
    applyCount: rows.length,
    errors: []
  }
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------
function requiredReason(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Please enter a reason for making these changes.')
  return value.trim()
}

function createAsset({ serial, type, make_model, onboard_date, notes, city, country, management_system, reason }) {
  const why = requiredReason(reason)
  serial = (serial || '').trim()
  if (!serial) throw new Error('Serial number is required.')
  type = type || (management_system === 'Jamf' ? 'MacBook' : 'Windows Laptop')
  if (!TYPES.includes(type)) throw new Error(`Unknown asset type "${type}".`)
  management_system = MANAGEMENT_SYSTEMS.includes(management_system) ? management_system : 'None'
  const ts = now()
  try {
    return db.transaction(() => {
      const info = db.prepare(
        `INSERT INTO assets (serial, type, make_model, onboard_date, status, assignee, assignee_email, notes, city, country, management_system, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(serial, type, make_model || null, onboard_date || null, 'In stock',
            null, null, notes || null,
            (city || '').trim() || null, (country || '').trim() || null, management_system, ts, ts)
      audit(info.lastInsertRowid, serial, 'created', null, null, `${type} · ${make_model || ''}`.trim())
      audit(info.lastInsertRowid, serial, 'creation reason', 'reason', null, why)
      return info.lastInsertRowid
    })()
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      throw new Error(`An asset with serial "${serial}" already exists.`)
    }
    throw e
  }
}

function saveAssetEdit({ id, revision, fields, assignment, reason }) {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Reload the device before editing it.')
  const note = requiredReason(reason)
  return db.transaction(() => {
    const current = db.prepare('SELECT edit_revision FROM assets WHERE id=?').get(id)
    if (!current) throw new Error('Asset not found. Nothing was saved.')
    if (current.edit_revision !== revision) return { conflict: true }
    editAsset(id, fields, note)
    if (assignment) editCurrentAssignment(id, assignment, note)
    return { ok: true }
  }).immediate()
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
      if (f === 'type' && !TYPES.includes(val)) throw new Error(`Unknown asset type "${val}".`)
      if (f === 'management_system' && !MANAGEMENT_SYSTEMS.includes(val)) {
        throw new Error(`Unknown management system "${val}".`)
      }
      sets.push(`${f} = @${f}`)
      params[f] = val || null
    }
  }
  if (!sets.length) return
  const cleanReason = requiredReason(reason)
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

function requireCalendarDate(value, label) {
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(value + 'T00:00:00Z') : null
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${label} must be a valid date in YYYY-MM-DD format.`)
  }
}

function checkAssignmentStart(id, date) {
  requireCalendarDate(date, 'Assignment date')
  const closed = db.prepare('SELECT return_date FROM assignment_history WHERE asset_id = ? AND return_date IS NOT NULL').all(id)
  let latest = ''
  for (const { return_date } of closed) {
    requireCalendarDate(return_date, 'Previous return date')
    if (return_date > latest) latest = return_date
  }
  if (date < latest) throw new Error(`Assignment date cannot be before the previous return date (${latest}).`)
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
  const nextEmail = (assignee_email || '').trim() || null
  if (!nextAssignee && !(a.management_system === 'Intune' && nextEmail)) throw new Error('Assigned user name is required.')
  const nextDate = assigned_date || open.assigned_date || today()
  const changes = []
  if (nextAssignee !== open.assignee) changes.push(['assignee', open.assignee, nextAssignee])
  if (nextEmail !== (open.assignee_email || null)) changes.push(['assignee_email', open.assignee_email, nextEmail])
  if (nextDate !== open.assigned_date) changes.push(['assigned_date', open.assigned_date, nextDate])
  if (!changes.length) return
  const cleanReason = requiredReason(reason)

  const tx = db.transaction(() => {
    if (nextDate !== open.assigned_date) checkAssignmentStart(id, nextDate)
    db.prepare(`UPDATE assignment_history SET assignee = ?, assignee_email = ?, assigned_date = ?, date_source = ? WHERE id = ?`)
      .run(nextAssignee, nextEmail, nextDate, nextDate !== open.assigned_date ? 'Recorded handover date' : open.date_source, open.id)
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
        reason: cleanReason || 'Current assignment edited', actor: getActor(),
        appStatus: 'Assigned', city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Assign: only allowed from "In stock". Opens a new history row.
function assign(id, { assignee, assignee_email, assigned_date, notes }, { dateSource = 'Recorded handover date', reason = notes } = {}) {
  const why = requiredReason(reason)
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  if (a.status !== 'In stock') {
    throw new Error(`Only "In stock" assets can be assigned. This asset is "${a.status}". Return it first.`)
  }
  assignee = (assignee || '').trim()
  const email = (assignee_email || '').trim() || null
  if (!assignee && !(a.management_system === 'Intune' && email)) throw new Error('Please enter who the asset is assigned to.')
  const d = assigned_date || today()
  const tx = db.transaction(() => {
    checkAssignmentStart(id, d)
    db.prepare(
      `INSERT INTO assignment_history (asset_id, assignee, assignee_email, assigned_date, return_date, notes, created_at, date_source)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`
    ).run(id, assignee, email, d, notes || null, now(), dateSource)
    db.prepare(`UPDATE assets SET status = 'Assigned', assignee = ?, assignee_email = ?, updated_at = ? WHERE id = ?`)
      .run(assignee, email, now(), id)
    audit(id, a.serial, 'assigned', 'status', a.status, 'Assigned')
    audit(id, a.serial, 'assigned', 'assignee', a.assignee, assignee)
    audit(id, a.serial, 'assignment reason', 'reason', null, why)
    if (a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'ASSIGN',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        appUserName: assignee, appUserEmail: email,
        reason: notes || 'Device assigned', actor: getActor(),
        appStatus: 'Assigned', city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Used by the assigned-devices bulk import: assigns even when the asset is
// already assigned (closes the open assignment first — a reassignment).
function importAssign(id, { assignee, assignee_email, assigned_date, notes }, { allowEmailOnly = false, dateSource = assigned_date ? 'Recorded handover date' : 'Import date', reason = 'Assignment from assigned-devices Excel import' } = {}) {
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  assignee = (assignee || '').trim()
  if (!assignee && !(allowEmailOnly && (assignee_email || '').trim())) throw new Error('Assignee (user name) is required.')
  if (a.status !== 'In stock' && a.status !== 'Assigned') {
    throw new Error(`Cannot assign a "${a.status}" asset via import.`)
  }
  const email = (assignee_email || '').trim() || null
  const d = assigned_date || today()
  const tx = db.transaction(() => {
    checkAssignmentStart(id, d)
    if (a.status === 'Assigned') {
      closeOpenAssignment(id, d)
      audit(id, a.serial, 'reassigned', 'assignee', a.assignee, assignee)
    } else {
      audit(id, a.serial, 'assigned', 'status', a.status, 'Assigned')
      audit(id, a.serial, 'assigned', 'assignee', a.assignee, assignee)
    }
    db.prepare(
      `INSERT INTO assignment_history (asset_id, assignee, assignee_email, assigned_date, return_date, notes, created_at, date_source)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`
    ).run(id, assignee, email, d, notes || null, now(), dateSource)
    db.prepare(`UPDATE assets SET status = 'Assigned', assignee = ?, assignee_email = ?, updated_at = ? WHERE id = ?`)
      .run(assignee, email, now(), id)
    audit(id, a.serial, 'assignment import reason', 'reason', null, reason)
    if (a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'ASSIGN',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        appUserName: assignee, appUserEmail: email,
        reason: notes || (a.status === 'Assigned' ? 'Device reassigned by import' : 'Device assigned by import'), actor: getActor(),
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
    const end = return_date || today()
    requireCalendarDate(end, 'Return date')
    requireCalendarDate(open.assigned_date, 'Current assignment date')
    if (end < open.assigned_date) {
      throw new Error(`Return date cannot be before the current assignment date (${open.assigned_date}).`)
    }
    db.prepare(`UPDATE assignment_history SET return_date = ? WHERE id = ?`)
      .run(end, open.id)
  }
  return open
}

// Return: closes the open assignment, asset goes back to "In stock".
function returnAsset(id, { return_date, notes }) {
  notes = requiredReason(notes)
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
    audit(id, a.serial, 'return reason', 'reason', null, notes)
    if (a.management_system === 'Jamf') {
      jamf.recordAssetChange({
        assetId: id, serial: a.serial, action: 'REMOVE',
        previousUserName: a.assignee, previousUserEmail: a.assignee_email,
        reason: notes || 'Device returned to stock', actor: getActor(),
        appStatus: 'In stock', city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Generic state change for In repair / Lost/stolen / Retired. Requires a note.
// Closes any open assignment first.
function changeStatus(id, newStatus, { notes, date } = {}) {
  if (!['In repair', 'Lost/stolen', 'Retired'].includes(newStatus)) throw new Error('Use the Assign or Return action to change a device assignment.')
  notes = requiredReason(notes)
  const a = db.prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
  if (!a) throw new Error('Asset not found.')
  if (a.status === newStatus) throw new Error(`Asset is already "${newStatus}".`)
  // Retired -> Assigned must go through In stock; enforced because assign() only
  // accepts "In stock". Returning to In stock from any state is allowed here only
  // via the explicit "Return to stock" path below.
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
        reason: notes || `Status changed to ${newStatus}`, actor: getActor(),
        appStatus: newStatus, city: a.city, country: a.country
      })
    }
  })
  tx()
}

// Move something back to "In stock" (e.g. out of repair). Allowed from any
// non-stock state; this is the only door back toward "Assigned".
function returnToStock(id, { notes } = {}) {
  notes = requiredReason(notes)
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
      type: 'MacBook',
      management_system: 'None',
      make_model: device.model || '',
      city: '',
      country: '',
      onboard_date: '',
      notes: assetNote, reason: closeReason
    })
    const assignment = jamfImportAssignment(device)
    if (assignment.mode === 'assign-new') importAssign(id, {
      assignee: assignment.assignee,
      assignee_email: assignment.email,
      assigned_date: importDate,
      notes: assignmentNote
    }, { allowEmailOnly: true, dateSource: 'Import date', reason: closeReason })
    editAsset(id, { management_system: 'Jamf' }, closeReason)
    const notification = findNotification.get(device.serial)
    if (notification) {
      db.prepare(`UPDATE jamf_notifications SET asset_id = ? WHERE id = ?`).run(id, notification.id)
      jamf.closeNotification(notification.id, closeReason, getActor())
    }
    return assignment.mode
  })

  for (const row of requested) {
    const serial = String(row?.serial || '').trim()
    if (!serial || !['assign-new', 'stock-new'].includes(row.mode)) {
      if (row?.mode === 'error') review++
      else skipped++
      continue
    }
    if (findAsset.get(serial)) { skipped++; continue }
    const device = findDevice.get(serial)
    if (!device) { skipped++; continue }
    try {
      if (applyOne(device) === 'assign-new') assigned++
      created++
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
      reason: closeReason,
      type: data.type || 'MacBook',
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
        assigned_date: data.assigned_date,
        notes: String(data.assignment_notes || '').trim() || (data.assigned_date ? 'Handover date recorded during Jamf import.' : 'Imported from Jamf; original assignment date unavailable.')
      }, { reason: closeReason })
    }
    if (managementSystem !== 'None') {
      editAsset(id, { management_system: managementSystem }, closeReason)
    }
    db.prepare(`UPDATE jamf_notifications SET asset_id = ? WHERE id = ?`).run(id, notification.id)
    jamf.closeNotification(notification.id, closeReason, getActor())
    return id
  })

  return { id: apply() }
}

module.exports = {
  STATUSES, ACTIVE_STATUSES, TYPES, MANAGEMENT_SYSTEMS, today,
  init, setActor, getActor, withActor: (name, fn) => requestActor.run(name, fn), recordDownload, downloadActivity,
  listAssets, registerRows, listFacets, counts, getAsset, previewJamfOnlyImport,
  createAsset, editAsset, saveAssetEdit,
  assign, importAssign, editCurrentAssignment, returnAsset, changeStatus, returnToStock,
  confirmJamfOnlyImport, createJamfOnlyAsset,
  _db: () => db
}
