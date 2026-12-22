'use strict'

// Run with an isolated Vite build: npx electron scripts/rehearsal-smoke.js /path/to/test/dist
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { app, BrowserWindow } = require('electron')
const XLSX = require('xlsx')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'assetflow-rehearsal-'))
const build = fs.realpathSync(process.argv[2])
process.env.ASSETFLOW_DATA_DIR = dir
process.env.ASSETFLOW_JAMF_FIXTURE = path.resolve(__dirname,'../fixtures/jamf-sample.json')
app.setPath('userData',path.join(dir,'profile'))
const db = require('../electron/db')
const { createServer } = require('../web/service')
const names = ['Engineer A','Engineer B']
const cookies = names.map(()=>randomUUID())
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms))
const lit = JSON.stringify

async function until(win, js, description) {
  for (let n=0;n<100;n++) {
    if (await win.webContents.executeJavaScript(js)) return
    await delay(50)
  }
  throw Error('Timed out: '+description)
}
const seen = (win,text)=>until(win,'document.body.innerText.includes('+lit(text)+')',text)
const click = (win,text,selector='button')=>until(win,`(()=>{const b=[...document.querySelectorAll(${lit(selector)})].find(e=>e.textContent.trim()===${lit(text)}&&!e.disabled);if(!b)return false;b.click();return true})()`,text)
const field = (win,selector,value)=>until(win,`(()=>{const e=${selector};if(!e)return false;Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${lit(value)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`,selector)
const fill = (win,label,v)=>field(win,`[...document.querySelectorAll('.modal label')].find(e=>e.textContent===${lit(label)})?.parentElement.querySelector('input,textarea')`,v)
const submit = (win,text)=>click(win,text,'.modal button')
const done = win=>until(win,"!document.querySelector('.modal')",'modal closed after save')

async function run(){
  db.init(path.join(dir,'asset-tracker.db'),'Fixture setup')
  const id=db.createAsset({serial:'DRILL-01',type:'Windows Laptop',management_system:'Intune',city:'London',reason:'Pilot fixture'})
  let remote=[{serialNumber:'DRILL-01',userDisplayName:'Different user',emailAddress:'drill@example.test'}]
  require('../electron/intuneClient').fetchWindows=async()=>remote
  const server=createServer(req=>names[cookies.indexOf((req.headers.cookie||'').replace(/^session=/,''))])
  // Replace only static serving for this drill; all API calls use the real web service.
  const handler=server.listeners('request')[0]
  server.removeListener('request',handler)
  server.on('request',(req,res)=>{
    if(req.url.startsWith('/api')) return handler(req,res)
    const file=path.resolve(build,'.'+(req.url==='/'?'/index.html':req.url))
    if(!file.startsWith(build+path.sep)||!fs.existsSync(file)){res.writeHead(404);res.end();return}
    res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png'})[path.extname(file)]||'application/octet-stream')
    fs.createReadStream(file).pipe(res)
  })
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  const wins=[]
  const request=(i,route,opts={})=>fetch(url+route,{...opts,headers:{...opts.headers,Cookie:'session='+cookies[i]}})
  async function api(i,name,payload){
    const r=await request(i,'/api',{method:'POST',body:JSON.stringify({name,payload})})
    const b=await r.json();assert.equal(r.status,200,b.error);return b.data
  }
  async function open(w){
    await w.loadURL(url);await seen(w,'DRILL-01')
    await field(w,"document.querySelector('input[placeholder*=serial]')",'DRILL-01')
    await until(w,"(()=>{const r=[...document.querySelectorAll('tr.click')].find(e=>e.textContent.includes('DRILL-01'));if(!r)return false;r.click();return true})()",'open search result')
    await seen(w,'Assignment history')
  }
  try{
    for(let i=0;i<2;i++){
      const w=new BrowserWindow({show:false,webPreferences:{partition:'drill-'+i}})
      wins.push(w);await w.webContents.session.cookies.set({url,name:'session',value:cookies[i]});await open(w)
    }
    const [a,b]=wins
    for(const [w,city] of [[a,'Pune'],[b,'Berlin']]){
      await click(w,'Edit');await fill(w,'City',city);await fill(w,'Reason for change *','Office verification')
    }
    await submit(a,'Save changes');await done(a)
    await submit(b,'Save changes');await seen(b,'Nothing from your edit was saved')
    await submit(b,'Discard draft and reload');await seen(b,'Pune')
    await click(b,'Edit');await fill(b,'City','Berlin');await fill(b,'Reason for change *','Office confirmed')
    b.webContents.session.webRequest.onBeforeRequest({urls:[url+'/api']},(_details,cb)=>cb({cancel:true}))
    await submit(b,'Save changes');await until(b,"Boolean(document.querySelector('.modal [role=alert]'))",'save failure visible')
    assert.equal(db.getAsset(id).asset.city,'Pune')
    b.webContents.session.webRequest.onBeforeRequest(null)
    await submit(b,'Save changes');await done(b);assert.equal(db.getAsset(id).asset.city,'Berlin')
    for(const [i,holder] of [[0,'Holder One'],[1,'Holder Two']]){
      const w=wins[i];await open(w);await click(w,'Assign');await fill(w,'Assign to *',holder)
      await fill(w,'Reason for change *','Handover to '+holder);await submit(w,'Assign');await done(w)
      if(i===0){await click(w,'Return');await fill(w,'Reason for change *','Returned at office');await submit(w,'Return to stock');await done(w)}
    }
    const periods=db.getAsset(id).history
    assert.equal(periods.length,2);assert.equal(periods[1].return_date,periods[0].assigned_date)
    assert.equal(periods[0].assignee,'Holder Two')
    await click(b,'Send to repair');await fill(b,'Reason / note *','Broken display');await submit(b,'Send to repair');await done(b)
    await click(b,'Return to stock');await fill(b,'Reason for change *','Repair verified');await submit(b,'Confirm');await done(b)
    assert.equal(db.getAsset(id).asset.status,'In stock')
    console.log('PASS browser: two searches, stale-edit warning, failed save and retry, same-day handover, repair and return to stock.')
    await api(0,'syncJamf');const jp=await api(1,'previewJamfOnlyImport')
    assert(jp.rows.length>0);assert.equal((await api(1,'confirmJamfOnlyImport',jp.rows)).created,jp.rows.length)
    const ir=await api(1,'syncIntune');const issue=ir.rows.find(r=>r.serial==='DRILL-01')
    assert.equal(issue.issue,'Intune assignment conflicts with In Stock')
    await api(0,'closeIntuneNotification',{id:issue.id,reason:'Verified local stock for drill'})
    remote=[];await api(1,'syncIntune');assert((await api(1,'intuneReview')).closed.some(r=>r.closedBy===names[0]))
    const book=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Serial number','City','Type'],['DRILL-02','Berlin','Windows Laptop'],['INVALID-ROW','London','Unsupported type'],['DRILL-03','Pune','MacBook']]),'Assets')
    const form=new FormData();form.append('file',new Blob([XLSX.write(book,{type:'buffer',bookType:'xlsx'})]),'pilot.xlsx')
    const uploaded=await request(0,'/api/import-preview',{method:'POST',body:form})
    const {preview}=(await uploaded.json()).data
    const beforeImport=db._db().prepare('SELECT count(*) n FROM assets').get().n
    await assert.rejects(request(1,'/api',{method:'POST',signal:AbortSignal.abort(),
      body:JSON.stringify({name:'confirmImport',payload:preview.rows})}),{name:'AbortError'})
    assert.equal(db._db().prepare('SELECT count(*) n FROM assets').get().n,beforeImport)
    const result=await api(1,'confirmImport',preview.rows);assert.equal(result.applied,2);assert.equal(result.failures[0].serial,'INVALID-ROW')
    const retryUpload=await request(1,'/api/import-preview',{method:'POST',body:form})
    const retry=(await retryUpload.json()).data.preview
    assert.equal(retry.unchangedCount,2);assert.equal(retry.newCount,0)
    for(const [i,route,sheet] of [[0,'export-register','Assets'],[1,'export-history','Assignment history']]){
      const r=await request(i,'/api/'+route);assert.equal(r.status,200)
      const rows=XLSX.utils.sheet_to_json(XLSX.read(Buffer.from(await r.arrayBuffer())).Sheets[sheet])
      assert(rows.some(row=>row['Serial number']==='DRILL-01'))
    }
    for(const w of wins){await click(w,'Reports');await seen(w,'Recent download activity');await seen(w,'Engineer A');await seen(w,'Engineer B')}
    const log=await api(0,'downloadActivity')
    assert(log.some(r=>r.actor===names[0] && r.kind==='Asset register'))
    assert(log.some(r=>r.actor===names[1] && r.kind==='Assignment history'))
    console.log('PASS service: fixture Jamf import, Intune review and closure, mixed Excel upload, both workbooks and named download log. Database:',dir)
  } finally {for(const w of wins)w.destroy();await new Promise(resolve=>server.close(resolve));db._db().close()}
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)})
