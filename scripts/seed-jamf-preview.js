'use strict'

const { app } = require('electron')
const fs = require('fs')
const path = require('path')
const db = require('../electron/db')
const jamf = require('../electron/jamf')

const ROOT = path.join(__dirname, '..')
const DATA_DIR = path.resolve(process.env.ASSETFLOW_DATA_DIR || path.join(ROOT, '.dev-data'))
const FIXTURE = path.resolve(process.env.ASSETFLOW_JAMF_FIXTURE || path.join(ROOT, 'fixtures', 'jamf-sample.json'))

console.log('Starting Jamf preview seed')

function get(serial) {
  return db._db().prepare(`SELECT * FROM assets WHERE serial = ? COLLATE NOCASE`).get(serial)
}

function create(serial, model, city, country) {
  const existing = get(serial)
  if (existing) return existing
  const id = db.createAsset({ reason: 'Register fixture device',
    serial,
    type: 'MacBook',
    management_system: 'None',
    make_model: model,
    city,
    country,
    onboard_date: '2026-01-15'
  })
  return db._db().prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
}

function assign(asset, name, email) {
  if (asset.status === 'In stock') {
    db.assign(asset.id, {
      assignee: name,
      assignee_email: email,
      assigned_date: '2026-07-10',
      notes: 'Preview assignment'
    })
  }
  return get(asset.serial)
}

app.whenReady().then(() => {
  try {
    console.log(`Opening preview database at ${DATA_DIR}`)
    fs.mkdirSync(DATA_DIR, { recursive: true })
    db.init(path.join(DATA_DIR, 'asset-tracker.db'), 'Jamf Preview Engineer')
    console.log('Preview database ready')

    assign(create('AF-MAC-001', 'MacBook Pro 14-inch', 'Manchester', 'United Kingdom'),
      'Asha Khan', 'asha.khan@example.com')
    assign(create('AF-MAC-002', 'MacBook Air 13-inch', 'London', 'United Kingdom'),
      'Ben Foster', 'ben.foster@example.com')
    assign(create('AF-MAC-003', 'MacBook Pro 13-inch', 'Pune', 'India'),
      'Carl Diaz', 'carl.diaz@example.com')
    create('AF-MAC-004', 'MacBook Air 13-inch', 'Pune', 'India')
    create('AF-MAC-005', 'MacBook Pro 16-inch', 'New York', 'United States')

    const returned = assign(create('AF-MAC-006', 'MacBook Air 15-inch', 'Berlin', 'Germany'),
      'Taylor Green', 'taylor.green@example.com')
    db.returnAsset(returned.id, { return_date: '2026-07-11', notes: 'Returned after user offboarding' })

    db._db().exec(`
      DELETE FROM jamf_notifications;
      DELETE FROM jamf_change_requests;
      DELETE FROM jamf_devices;
      DELETE FROM jamf_sync_runs;
      UPDATE assets SET management_system = 'Jamf' WHERE serial LIKE 'AF-MAC-%';
    `)

    const track = (serial, action, reason, previous = {}) => {
      const item = get(serial)
      jamf.recordAssetChange({
        assetId: item.id, serial: item.serial, action,
        previousUserName: previous.name, previousUserEmail: previous.email,
        appUserName: item.assignee, appUserEmail: item.assignee_email,
        reason, actor: db.getActor(), appStatus: item.status,
        city: item.city, country: item.country
      })
    }
    track('AF-MAC-001', 'ASSIGN', 'New user setup completed')
    track('AF-MAC-002', 'ASSIGN', 'New user setup completed')
    track('AF-MAC-006', 'REMOVE', 'User offboarded; Mac returned to stock', {
      name: returned.assignee, email: returned.assignee_email
    })

    const parsed = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))
    const result = jamf.runSyncFromDevices(parsed.devices, { source: 'Preview', actor: db.getActor() })
    console.log(`Jamf preview seeded: ${result.deviceCount} Jamf devices, ${result.openCount} review items`)
    app.exit(0)
  } catch (error) {
    console.error(error.stack || String(error))
    app.exit(1)
  }
})
