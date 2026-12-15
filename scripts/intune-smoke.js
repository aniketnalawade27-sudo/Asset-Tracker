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
  const edit = { serial: 'WIN-1', name: device.userDisplayName, email: device.emailAddress, status: 'Assigned', type: 'Laptop' }
  const payload = { revision: first.revision, rows: [edit] }
  assert.throws(() => intune.confirm({ ...payload, rows: [edit, { ...edit, serial: 'WIN-2', name: '' }] }))
  assert.equal(intune.review().rows.filter(r => r.issue === 'Intune only').length, 2)
  assert.equal(intune.confirm(payload).created, 1)
  assert.equal(intune.confirm(payload).created, 0)
  devices = []
  let review = await intune.sync()
  const missing = review.rows.find(r => r.serial === edit.serial)
  assert.equal(missing.issue, 'Assigned device missing from Intune')
  assert.throws(() => intune.confirm(payload), /refreshed/)
  db.returnAsset(missing.asset.id, {})
  devices = [device]
  assert.equal((await intune.sync()).rows[0].issue, 'In stock but still in Intune')
  devices = []
  review = await intune.sync()
  assert.equal(review.rows.length, 0)
  client.fetchWindows = async () => { throw new Error('interrupted') }
  await assert.rejects(intune.sync(), /interrupted/)
  assert.equal(intune.review().revision, review.revision)
  console.log('Intune smoke checks passed.')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
