'use strict'

const assert = require('node:assert/strict')
const { app } = require('electron')
const db = require('../electron/db')
const client = require('../electron/intuneClient')
const intune = require('../electron/intune')

app.whenReady().then(async () => {
  db.init(':memory:', 'Intune test engineer')
  const device = { serialNumber: 'WIN-1', userDisplayName: 'Test User', emailAddress: 'user@example.test' }
  let devices = [device, { serialNumber: 'WIN-2' }, { serialNumber: 'DUP' }, { serialNumber: 'dup' }, {}]
  client.fetchWindows = async () => devices
  const [first, second] = await Promise.all([intune.sync(), intune.sync()])
  assert.equal(first.revision, second.revision)
  assert.equal(first.missingSerial, 1)
  assert.equal(first.rows.filter(r => r.issue === 'Intune only').length, 2)
  const duplicate = first.rows.find(r => r.issue === 'Duplicate serial in Intune')
  assert.throws(() => intune.closeNotification({ id: duplicate.id, reason: ' ' }), /reason/)
  const closed = intune.closeNotification({ id: duplicate.id, reason: 'Verified duplicate with support' })
  assert(!closed.rows.some(r => r.id === duplicate.id))
  assert.equal(closed.closed[0].closedBy, 'Intune test engineer')
  assert.equal(closed.closed[0].closeReason, 'Verified duplicate with support')
  assert.equal(closed.closed[0].serial, duplicate.serial)
  assert.throws(() => intune.closeNotification({ id: duplicate.id, reason: 'Again' }), /no longer open/)
  const edit = { serial: 'WIN-1', name: device.userDisplayName, email: device.emailAddress, status: 'Assigned', type: 'Windows Laptop' }
  const payload = { revision: first.revision, rows: [edit] }
  assert.throws(() => intune.confirm({ ...payload, rows: [edit, { ...edit, serial: 'WIN-2', type: 'Invalid' }] }))
  assert.equal(intune.review().rows.filter(r => r.issue === 'Intune only').length, 2)
  Object.assign(edit, { onboard_date: '2024-03-01', assigned_date: '2024-03-05', notes: 'Verified device', assignment_notes: 'Verified assignment' })
  const added = intune.confirm(payload)
  assert.equal(added.created, 1)
  const saved = db.getAsset(added.id)
  assert(saved.audit.some(e => e.field === 'reason' && e.new_value === 'Created from the latest Intune inventory'))
  assert(saved.audit.some(e => e.field === 'reason' && e.new_value === 'Assignment recorded during Intune import'))
  assert(db._db().prepare("SELECT 1 FROM audit_log WHERE action='Intune sync' AND field='reason' AND length(new_value)>0").get())
  assert.equal(saved.asset.notes, edit.notes)
  assert.equal(saved.asset.onboard_date, edit.onboard_date)
  assert.equal(saved.history[0].assigned_date, edit.assigned_date)
  assert.equal(saved.history[0].date_source,'Recorded handover date')
  assert.equal(saved.history[0].notes, edit.assignment_notes)
  assert.equal(intune.confirm(payload).created, 0)
  assert.equal(intune.confirm({ ...payload, rows: [{serial:'WIN-2', email:'partial@example.test'}] }).created, 1)
  const pending = intune.review().rows.find(r => r.serial === 'WIN-2')
  assert.equal(pending.asset.status, 'Assigned')
  assert.equal(pending.asset.assignee_email, 'partial@example.test')
  assert.equal(pending.asset.type, 'Windows Laptop')
  assert.equal(pending.issue, 'No assignee, but present in Intune')
  assert(!intune.review().rows.some(r => r.serial === 'WIN-1'), 'matching assignment ignores blank model and location')
  const original = devices
  devices = [{ ...device, emailAddress: 'other@example.test' }]
  assert.equal((await intune.sync()).rows.find(r => r.serial === 'WIN-1').issue, 'Assigned user does not match')
  devices = original
  const recurring = await intune.sync()
  assert(!recurring.rows.some(r => r.serial === 'WIN-1'))
  assert(recurring.rows.some(r => r.issue === duplicate.issue && r.id !== duplicate.id))
  assert.equal(recurring.closed[0].id, duplicate.id)
  assert.equal(db.getAsset(pending.asset.id).history.length, 1)
  db.editAsset(pending.asset.id, {type:'Windows Laptop',city:'Test City',country:'Test Country',make_model:'Test model'}, 'Reviewed inventory')
  db.returnAsset(pending.asset.id, { notes: 'Fixture handover',})
  devices = []
  let review = await intune.sync()
  const missing = review.rows.find(r => r.serial === edit.serial)
  assert.equal(missing.issue, 'Assigned device missing from Intune')
  assert.throws(() => intune.confirm(payload), /refreshed/)
  db.returnAsset(missing.asset.id, { notes: 'Fixture handover',})
  devices = [device]
  assert.equal((await intune.sync()).rows.find(r => r.serial === 'WIN-1').issue, 'Intune assignment conflicts with In Stock')
  db.editAsset(missing.asset.id, {city:'Test City',country:'Test Country',make_model:'Test model'}, 'Reviewed inventory')
  devices = []
  review = await intune.sync()
  assert.equal(review.rows.length, 0)
  devices = [{ serialNumber: 'STOCK-ONLY' }, { serialNumber: 'NAME-ONLY', userDisplayName: 'Name Only' }]
  review = await intune.sync()
  assert.equal(intune.confirm({revision:review.revision, rows:review.importable}).created, 2)
  const stock = db.listAssets({ search: 'STOCK-ONLY' }).rows[0]
  assert.equal(stock.status, 'In stock')
  assert.equal(db.getAsset(stock.id).history.length, 0)
  assert.equal(db.listAssets({ search: 'NAME-ONLY' }).rows[0].status, 'Assigned')
  devices = []
  assert(!(await intune.sync()).rows.some(r => r.serial === stock.serial))
  assert.equal(db.getAsset(stock.id).asset.status, 'In stock')
  devices = [{ ...device, serialNumber: ' SystemSerialNumber ' }]
  review = await intune.sync()
  assert.equal(review.rows.find(r => r.serial === 'SystemSerialNumber').issue, 'Wrong serial number')
  assert.equal(intune.confirm({ revision: review.revision, rows: [{serial:'SystemSerialNumber'}] }).created, 0)
  const placeholderId = db.createAsset({ reason: 'Register fixture device', serial:'SystemSerialNumber', management_system:'Intune' })
  assert.equal(intune.review().rows.find(r => r.issue === 'Wrong serial number').asset.id, placeholderId)
  devices = []
  review = await intune.sync()
  assert.equal(review.rows.find(r => r.issue === 'Wrong serial number').present, false)
  db.editAsset(placeholderId, {serial:'WIN-CORRECTED'}, 'Verified device serial')
  assert(!intune.review().rows.some(r => r.issue === 'Wrong serial number'))
  client.fetchWindows = async () => { throw new Error('interrupted') }
  await assert.rejects(intune.sync(), /interrupted/)
  assert.equal(intune.review().revision, review.revision)
  assert.equal(intune.review().health.outcome, 'Failed')
  assert.equal(intune.review().synced, review.synced)
  const { createScheduler } = require('../electron/dailySchedule')
  const tick = createScheduler('Intune')
  const nextTime = (day, hour) => new Date(2030, 0, day, hour)
  let reads = 0
  client.fetchWindows = async () => { reads++; return [] }
  assert.equal(await tick(nextTime(1, 8)), false)
  const together = await Promise.all([tick(nextTime(1, 9)), createScheduler('Intune')(nextTime(1, 9)), intune.sync()])
  assert.deepEqual(together.slice(0, 2), [true, false])
  assert.equal(reads, 1)
  assert.equal(await createScheduler('Intune')(nextTime(1, 17)), false)
  let jamfReads = 0
  require('../electron/jamfClient').fetchInventory = async () => { jamfReads++; return { devices: [] } }
  const jamfTick = createScheduler('Jamf')
  assert.equal(await jamfTick(nextTime(1, 8)), false)
  const [scheduled] = await Promise.all([jamfTick(nextTime(1, 9)), require('../electron/jamf').runConfiguredSync('tester')])
  assert.equal(scheduled, true)
  assert.equal(await createScheduler('Jamf')(nextTime(1, 17)), false)
  assert.equal(jamfReads, 1)
  assert.equal(await jamfTick(nextTime(2, 15)), true)
  await intune.sync()
  assert.equal(reads, 2)
  assert.equal(await tick(nextTime(2, 15)), true)
  assert.equal(intune.review().health.outcome, 'Successful')
  const jamf = require('../electron/jamf')
  const latest = jamf.getOverview().lastSync.id
  require('../electron/jamfClient').fetchInventory = async () => { throw new Error('fixture unavailable') }
  await assert.rejects(jamf.runConfiguredSync('tester'), /fixture unavailable/)
  assert.equal(jamf.getOverview().health.outcome, 'Failed')
  assert.equal(jamf.getOverview().lastSync.id, latest)
  console.log('Intune smoke checks passed.')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
