'use strict'

const db = require('./db')
const client = require('./intuneClient')
const norm = value => String(value || '').trim().toLowerCase()
const placeholderSerial = serial => norm(serial) === 'systemserialnumber'
let syncing

function snapshot() {
  const handle = db._db()
  handle.exec('CREATE TABLE IF NOT EXISTS intune_snapshot (id INTEGER PRIMARY KEY CHECK (id=1), revision INTEGER NOT NULL, synced TEXT NOT NULL, inventory TEXT NOT NULL)')
  const row = handle.prepare('SELECT * FROM intune_snapshot WHERE id=1').get()
  return row ? { revision: row.revision, synced: row.synced, devices: JSON.parse(row.inventory) } : { revision: 0, synced: null, devices: [] }
}

async function sync(actor = db.getActor()) {
  if (syncing) return syncing
  const before = snapshot().revision
  syncing = require('./dailySchedule').trackAttempt(db._db(), 'Intune', async () => {
    const devices = await client.fetchWindows()
    const handle = db._db()
    handle.transaction(() => {
      if (snapshot().revision !== before) return
      handle.prepare('INSERT OR REPLACE INTO intune_snapshot VALUES (1, ?, ?, ?)').run(before + 1, new Date().toISOString(), JSON.stringify(devices))
      handle.prepare(`INSERT INTO audit_log(actor,action,field,new_value,at) VALUES (?,'Intune sync','reason',?,CURRENT_TIMESTAMP)`)
        .run(actor, 'Refreshed Windows inventory to compare Intune and AssetFlow assignments.')
    }).immediate()
  }).then(review).finally(() => { syncing = null })
  return syncing
}

function compareInventory() {
  const { revision, synced, devices } = snapshot()
  const rows = []
  const inventory = db._db().prepare('SELECT id, serial, type, make_model, status, assignee, assignee_email, management_system, city, country FROM assets').all()
  const assets = new Map(inventory.map(a => [norm(a.serial), a]))
  const counts = new Map()
  let missingSerial = 0
  for (const device of devices) {
    const key = norm(device.serialNumber)
    if (!key) missingSerial++
    else counts.set(key, (counts.get(key) || 0) + 1)
  }
  const visited = new Set()
  for (const device of devices) {
    const key = norm(device.serialNumber)
    if (!key || visited.has(key)) continue
    visited.add(key)
    const asset = assets.get(key)
    let issue
    if (placeholderSerial(key)) issue = 'Wrong serial number'
    else if (counts.get(key) > 1) issue = 'Duplicate serial in Intune'
    else if (!asset) issue = 'Intune only'
    else if (asset.management_system !== 'Intune') issue = 'Management system differs'
    else if (!norm(device.userDisplayName) && !norm(device.emailAddress)) issue = 'No assignee, but present in Intune'
    else if (asset.status === 'In stock') issue = 'Intune assignment conflicts with In Stock'
    else if (asset.status !== 'Assigned' || norm(asset.assignee) !== norm(device.userDisplayName) ||
      norm(asset.assignee_email) !== norm(device.emailAddress)) issue = 'Assigned user does not match'
    if (issue) rows.push({ issue, serial: device.serialNumber.trim(), make_model: [device.manufacturer, device.model].filter(Boolean).join(' '),
      name: device.userDisplayName || '', email: device.emailAddress || '', asset })
  }
  if (synced) for (const asset of inventory) {
    if (asset.management_system !== 'Intune' || counts.has(norm(asset.serial))) continue
    if (placeholderSerial(asset.serial)) {
      rows.push({ issue: 'Wrong serial number', present: false, serial: asset.serial, asset })
    } else if (asset.status === 'Assigned') {
      rows.push({ issue: 'Assigned device missing from Intune', serial: asset.serial, asset })
    }
  }
  rows.sort((a,b) => a.serial.localeCompare(b.serial))
  return { revision, synced, count: devices.length, missingSerial, rows,
    health: require('./dailySchedule').syncHealth(db._db(), 'Intune', synced),
    schedule: require('./dailySchedule').scheduleLabel() }
}

function ensureNotifications(handle) {
  handle.exec(`CREATE TABLE IF NOT EXISTS intune_review_items (
    id INTEGER PRIMARY KEY, serial_key TEXT NOT NULL, signature TEXT NOT NULL,
    first_seen TEXT NOT NULL, closed_at TEXT, closed_by TEXT, reason TEXT, record TEXT,
    current INTEGER NOT NULL DEFAULT 1);
    CREATE UNIQUE INDEX IF NOT EXISTS intune_current_item ON intune_review_items(serial_key) WHERE current = 1`)
}

function review() {
  const handle = db._db()
  ensureNotifications(handle)
  return handle.transaction(() => {
    const state = compareInventory()
    const previous = new Map(handle.prepare('SELECT * FROM intune_review_items WHERE current=1').all().map(r => [r.serial_key, r]))
    const insert = handle.prepare('INSERT INTO intune_review_items(serial_key,signature,first_seen) VALUES (?,?,?)')
    const log = handle.prepare(`INSERT INTO audit_log(asset_id,serial,actor,action,field,new_value,at)
      VALUES (?,?,'Intune review',?,'reason',?,CURRENT_TIMESTAMP)`)
    const expire = item => {
      if (item.closed_at) handle.prepare('UPDATE intune_review_items SET current=0 WHERE id=?').run(item.id)
      else {
        handle.prepare('DELETE FROM intune_review_items WHERE id=?').run(item.id)
        const [issue, , , , assetId] = JSON.parse(item.signature)
        log.run(assetId ?? null, item.serial_key, 'resolved Intune notification', 'Latest inventory comparison no longer matches: ' + issue)
      }
    }
    const now = new Date().toISOString()
    const open = []
    for (const row of state.rows) {
      const key = norm(row.serial)
      const signature = JSON.stringify([row.issue, row.present !== false, norm(row.name), norm(row.email),
        row.asset?.id, row.asset?.status, norm(row.asset?.assignee), norm(row.asset?.assignee_email), row.asset?.management_system])
      let item = previous.get(key)
      previous.delete(key)
      if (!item || item.signature !== signature) {
        if (item) expire(item)
        item = { id: insert.run(key, signature, now).lastInsertRowid, first_seen: now }
        log.run(row.asset?.id ?? null, row.serial, 'opened Intune notification', 'Latest inventory comparison: ' + row.issue)
      }
      if (!item.closed_at) open.push({ ...row, id: item.id, firstSeen: item.first_seen, lastChecked: state.synced })
    }
    previous.forEach(expire)
    const closed = handle.prepare('SELECT * FROM intune_review_items WHERE closed_at IS NOT NULL ORDER BY closed_at DESC, id DESC').all()
      .map(item => ({ ...JSON.parse(item.record), closedAt: item.closed_at, closedBy: item.closed_by, closeReason: item.reason }))
    return { ...state, rows: open, closed, importable: state.rows.filter(r => r.issue === 'Intune only') }
  })()
}

function closeNotification({ id, reason }) {
  const handle = db._db()
  const note = String(reason || '').trim()
  if (!note) throw new Error('Enter a reason for closing this notification.')
  return handle.transaction(() => {
    const row = review().rows.find(r => r.id === id)
    if (!row) throw new Error('This notification is no longer open. Refresh the review queue.')
    handle.prepare('UPDATE intune_review_items SET closed_at=?, closed_by=?, reason=?, record=? WHERE id=?')
      .run(new Date().toISOString(), db.getActor(), note, JSON.stringify(row), id)
    handle.prepare(`INSERT INTO audit_log(asset_id,serial,actor,action,field,new_value,at)
      VALUES (?,?,?,'closed Intune notification','reason',?,CURRENT_TIMESTAMP)`).run(row.asset?.id ?? null,row.serial,db.getActor(),note)
    return review()
  }).immediate()
}

function confirm({ revision, rows }) {
  return db._db().transaction(() => {
    const state = compareInventory()
    if (!state.synced || state.revision !== revision) throw new Error('Intune was refreshed. Reopen the import preview.')
    const eligible = new Map(state.rows.filter(r => r.issue === 'Intune only').map(r => [norm(r.serial), r]))
    let created = 0
    let createdId
    for (const edit of rows) {
      const key = norm(edit.serial)
      const source = eligible.get(key)
      if (!source) continue
      if (edit.type && !db.TYPES.includes(edit.type)) throw new Error('Invalid device type for ' + source.serial)
      if (edit.status && !['Assigned', 'In stock'].includes(edit.status)) throw new Error('Invalid assignment status for ' + source.serial)
      const name = (edit.name ?? source.name).trim()
      const email = (edit.email ?? source.email).trim()
      const assigned = edit.status !== 'In stock' && (name || email)
      const id = db.createAsset({ serial: source.serial, type: edit.type || 'Windows Laptop', make_model: edit.make_model ?? source.make_model,
        city: edit.city, country: edit.country, management_system: 'Intune', onboard_date: edit.onboard_date,
        notes: edit.notes ?? 'Imported from Intune', reason: 'Created from the latest Intune inventory' })
      if (assigned) db.assign(id, { assignee: name, assignee_email: email, assigned_date: edit.assigned_date,
        notes: edit.assignment_notes || (edit.assigned_date ? 'Handover date recorded during Intune import.' : 'Imported from Intune. Assignment recorded on import date.') },
        { dateSource: edit.assigned_date ? 'Recorded handover date' : 'Import date', reason: 'Assignment recorded during Intune import' })
      createdId = id
      eligible.delete(key)
      created++
    }
    return rows.length === 1 && created ? { created, id: createdId } : { created }
  }).immediate()
}

module.exports = { review, sync, confirm, closeNotification }
