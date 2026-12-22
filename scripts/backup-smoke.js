'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const Database = require('better-sqlite3')
const { app } = require('electron')
const db = require('../electron/db')
const jamf = require('../electron/jamf')
const intune = require('../electron/intune')
const { saveSnapshot } = require('../electron/backup')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assetflow-backup-test-'))
app.setPath('userData', path.join(dir, 'test-profile'))
const source = path.join(dir, 'asset-tracker.db')
const image = name => path.join(dir, name + '.db')

function contents(handle) {
  const schema = handle.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()
  const tables = {}
  for (const {type,name} of schema) if (type === 'table') {
    tables[name] = handle.prepare('SELECT * FROM "' + name.replaceAll('"','""') + '" ORDER BY rowid').all()
  }
  return {schema, tables}
}

async function verifyRestore(file, expected, restored) {
  const backup = new Database(file, {readonly:true,fileMustExist:true})
  try { await backup.backup(restored) } finally { backup.close() }
  const test = new Database(restored, {readonly:true,fileMustExist:true})
  try {
    assert.equal(test.pragma('integrity_check', {simple:true}), 'ok')
    assert.deepEqual(test.pragma('foreign_key_check'), [])
    assert.deepEqual(contents(test), expected)
  } finally { test.close() }
}

async function testBackup() {
  db.init(source,'Fixture engineer')
  const id = db.createAsset({serial:'BACKUP-TEST',city:'London',reason:'Fixture setup'})
  db.assign(id,{assignee:'Test user',notes:'Fixture handover'})
  jamf.runSyncFromDevices([{serial:'MAC-ONLY',userName:'Test user'}],{source:'Fixture'})
  require('../electron/intuneClient').fetchWindows = async () => [{serialNumber:'WIN-ONLY'}]
  await intune.sync()
  const handle = db._db()
  const before = contents(handle)
  assert(before.tables.jamf_notifications.length && before.tables.intune_review_items.length)
  let committed = false
  await saveSnapshot(source,image('desktop-backup'),{progress({remainingPages}) {
    if (remainingPages && !committed) {
      db.saveAssetEdit({id,revision:db.getAsset(id).asset.edit_revision,fields:{city:'Pune'},
        assignment:{assignee:'Corrected user'},reason:'Concurrent fixture edit'})
      committed = true
    }
    return 8
  }})
  assert(committed && db.getAsset(id).asset.city === 'Pune')
  await verifyRestore(image('desktop-backup'),before,image('desktop-restored'))
  await assert.rejects(saveSnapshot(source,source), /separate/)

  const child = spawn(process.execPath,['web/server.js'],{cwd:path.resolve(__dirname,'..'),
    env:{...process.env, ASSETFLOW_WEB_PORT:'0', ASSETFLOW_WEB_HOST:'127.0.0.1', ASSETFLOW_DATA_DIR:dir,
      ASSETFLOW_JAMF_FIXTURE:path.resolve(__dirname,'../fixtures/jamf-sample.json')},stdio:['ignore','pipe','ignore']})
  const exited = once(child,'exit')
  try {
    const url = await new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>reject(Error('Test web service did not start')),15000)
      child.stdout.on('data', chunk=>{
        const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match) { clearTimeout(timer); resolve(match[0]) }
      })
      exited.then(()=>{clearTimeout(timer);reject(Error('Test service stopped'))},reject)
    })
    const baseline = contents(handle)
    handle.exec('BEGIN IMMEDIATE')
    try {
      db.saveAssetEdit({id,revision:db.getAsset(id).asset.edit_revision,fields:{city:'Berlin'},
        assignment:{assignee:'Another user'},reason:'Second concurrent fixture edit'})
      const response = await fetch(url+'/api/backup',{signal:AbortSignal.timeout(15000)})
      assert.equal(response.status,200)
      assert.match(response.headers.get('content-disposition'),/attachment; filename="assetflow-backup-/)
      handle.exec('COMMIT')
      fs.writeFileSync(image('downloaded-backup'),Buffer.from(await response.arrayBuffer()),{mode:0o600})
    } finally { if (handle.inTransaction) handle.exec('ROLLBACK') }
    assert.equal(db.getAsset(id).asset.city,'Berlin')
    await verifyRestore(image('downloaded-backup'),baseline,image('web-restored'))
    console.log('PASS: desktop snapshot and web backup download restored; both match every table and schema object, including assignments, audit and review records, during concurrent edits.')
    console.log('Fixture backups and restored test databases:',dir)
  } finally { child.kill(); await exited }
}

app.whenReady().then(testBackup).then(()=>app.exit(0),err=>{console.error(err);app.exit(1)})
