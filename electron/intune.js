'use strict'

const db = require('./db')
const client = require('./intuneClient')
const norm = value => String(value || '').trim().toLowerCase()
let syncing

function snapshot() {
  const handle = db._db()
  handle.exec('CREATE TABLE IF NOT EXISTS intune_snapshot (id INTEGER PRIMARY KEY CHECK (id=1), revision INTEGER NOT NULL, synced TEXT NOT NULL, inventory TEXT NOT NULL)')
  const row = handle.prepare('SELECT * FROM intune_snapshot WHERE id=1').get()
  return row ? { revision: row.revision, synced: row.synced, devices: JSON.parse(row.inventory) } : { revision: 0, synced: null, devices: [] }
}

async function sync() {
  if (syncing) return syncing
  const before = snapshot().revision
  syncing = client.fetchWindows().then(devices => {
    const handle = db._db()
    handle.transaction(() => {
      if (snapshot().revision !== before) return
      handle.prepare('INSERT OR REPLACE INTO intune_snapshot VALUES (1, ?, ?, ?)').run(before + 1, new Date().toISOString(), JSON.stringify(devices))
    }).immediate()
    return review()
  }).finally(() => { syncing = null })
  return syncing
}

function review() {
  const { revision, synced, devices } = snapshot()
  const rows = []
  const inventory = db._db().prepare('SELECT id, serial, status, assignee, assignee_email, management_system, city, country FROM assets').all()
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
    if (counts.get(key) > 1) issue = 'Duplicate serial in Intune'
    else if (!asset) issue = 'Intune only'
    else if (asset.management_system !== 'Intune') issue = 'Management system differs'
    else if (asset.status === 'In stock') issue = 'In stock but still in Intune'
    else if (asset.status === 'Assigned' && (norm(asset.assignee) !== norm(device.userDisplayName) || norm(asset.assignee_email) !== norm(device.emailAddress))) issue = 'Assigned user differs'
    if (issue) rows.push({ issue, serial: device.serialNumber.trim(), make_model: [device.manufacturer, device.model].filter(Boolean).join(' '),
      name: device.userDisplayName || '', email: device.emailAddress || '', asset })
  }
  if (synced) for (const asset of inventory) {
    if (asset.management_system === 'Intune' && asset.status === 'Assigned' && !counts.has(norm(asset.serial))) {
      rows.push({ issue: 'Assigned device missing from Intune', serial: asset.serial, asset })
    }
  }
  rows.sort((a,b) => a.serial.localeCompare(b.serial))
  return { revision, synced, count: devices.length, missingSerial, rows }
}

function confirm({ revision, rows }) {
  return db._db().transaction(() => {
    const state = review()
    if (!state.synced || state.revision !== revision) throw new Error('Intune was refreshed. Reopen the import preview.')
    const eligible = new Map(state.rows.filter(r => r.issue === 'Intune only').map(r => [norm(r.serial), r]))
    let created = 0
    for (const edit of rows) {
      const key = norm(edit.serial)
      const source = eligible.get(key)
      if (!source) continue
      if (!db.TYPES.includes(edit.type) || !['Assigned', 'In stock'].includes(edit.status)) throw new Error('Choose type and status for ' + source.serial)
      if (edit.status === 'Assigned' && (!norm(edit.name) || !norm(edit.email))) throw new Error('Enter the user name and email for ' + source.serial)
      const id = db.createAsset({ serial: source.serial, type: edit.type, make_model: edit.make_model, city: edit.city, country: edit.country, management_system: 'Intune', notes: 'Imported from Intune' })
      if (edit.status === 'Assigned') db.assign(id, { assignee: edit.name, assignee_email: edit.email, notes: 'Imported from Intune. Assignment recorded on import date.' })
      eligible.delete(key)
      created++
    }
    return { created }
  }).immediate()
}

module.exports = { review, sync, confirm }
