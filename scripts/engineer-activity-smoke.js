'use strict'

const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app } = require('electron')
const XLSX = require('xlsx')
const Database = require('better-sqlite3')
const db = require('../electron/db')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assetflow-two-engineers-'))
process.env.ASSETFLOW_DATA_DIR = dir
app.setPath('userData', path.join(dir, 'profile'))
const { createServer } = require('../web/service')

async function test() {
  db.init(path.join(dir,'asset-tracker.db'), 'Test process')
  const id = db.createAsset({serial:'LOCAL-TEST', reason:'Fixture setup'})
  db.createAsset({serial:'LOCAL-STOCK', reason:'Fixture setup'})
  db.assign(id,{assignee:'Sample holder',notes:'Test handover'})
  const tokens = [randomUUID(), randomUUID()]
  const names = ['Engineer A', 'Engineer B']
  const sessions = new Map(tokens.map((t,i)=>['session='+t,names[i]]))
  const server = createServer(req=>sessions.get(req.headers.cookie))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base = 'http://127.0.0.1:'+server.address().port
  const request = (i, route, body) => fetch(base+route,{method:body?'POST':'GET',
    headers:{cookie:'session='+tokens[i], 'Content-Type':'application/json'}, body:body && JSON.stringify(body)})
  const api = async (i,name,payload) => {
    const response = await request(i,'/api',{name,payload})
    assert.equal(response.status,200)
    return (await response.json()).data
  }
  try {
    assert.equal((await fetch(base+'/api/backup')).status,401)
    for (const [i,name] of names.entries()) {
      const current = await api(i,'getAsset',id)
      const save = await api(i,'saveAssetEdit',{id,revision:current.asset.edit_revision, fields:{city:'Office '+i},
        actor:names[1-i],reason:'Office verified by '+name})
      assert(save.ok)
    }
    const {audit} = await api(0,'getAsset',id)
    for (const [i,name] of names.entries()) {
      assert(audit.some(e=>e.actor===name && e.field==='city' && e.new_value==='Office '+i))
      assert(audit.some(e=>e.actor===name && e.new_value==='Office verified by '+name))
    }
    // Overlap large/async downloads from both sessions on the same service.
    await Promise.all(names.map(async (_,i)=>{
      const filter = i===0 ? {status:'In stock'} : {}
      await Promise.all([['export-register','Assets',i===0?1:2],['export-history','Assignment history',1],['backup',null,2]]
        .map(async ([route,sheet,count])=>{
          const res = await request(i,'/api/'+route, route==='export-register'?{filters:filter}:null)
          assert.equal(res.status,200)
          const bytes = Buffer.from(await res.arrayBuffer())
          if (sheet) assert.equal(XLSX.utils.sheet_to_json(XLSX.read(bytes).Sheets[sheet]).length,count)
          else {
            const copy = new Database(bytes)
            try { assert.equal(copy.prepare('SELECT count(*) n FROM assets').get().n,count) } finally { copy.close() }
          }
        }))
    }))
    const log = await api(1,'downloadActivity')
    assert.equal(log.length,6)
    assert.deepEqual(await api(0,'downloadActivity'),log)
    for (const [i,name] of names.entries()) {
      const own = log.filter(row=>row.actor===name)
      assert.equal(own.length,3)
      for (const [kind,count] of [['Asset register',i===0?1:2],['Assignment history',1],['Database backup',2]])
        assert(own.some(row=>row.kind===kind && row.record_count===count && row.at))
    }
    console.log('PASS: two named edits and six overlapping downloads attributed to their own sessions; files, activity counts and timestamps verified.')
  } finally {
    await new Promise(resolve=>server.close(resolve))
    db._db().close()
  }
}
app.whenReady().then(test).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)})
