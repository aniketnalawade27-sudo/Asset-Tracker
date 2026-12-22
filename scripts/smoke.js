'use strict'
// Headless smoke test of the data layer. Runs inside Electron (so the
// better-sqlite3 ABI matches) but never opens a window. Exits non-zero on
// failure so CI/manual runs can tell.
const { app } = require('electron')
const path = require('path')
const os = require('os')
const fs = require('fs')
const XLSX = require('xlsx')
const db = require('../electron/db')
const excel = require('../electron/excel')

function assert(cond, msg) { if (!cond) { throw new Error('ASSERT FAILED: ' + msg) } }

app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-smoke-'))
  const dbPath = path.join(tmp, 'test.db')
  try {
    db.init(dbPath, 'tester')

    // create (with region)
    const id = db.createAsset({ reason: 'Register fixture device', serial: 'SN-001', type: 'Windows Laptop', make_model: 'Dell 7420', onboard_date: '2024-01-01', city: 'London', country: 'United Kingdom' })
    assert(id > 0, 'createAsset returns id')
    assert(db.getAsset(id).asset.city === 'London' && db.getAsset(id).asset.country === 'United Kingdom', 'city/country stored')

    // facets + active count + filters
    const fac = db.listFacets()
    assert(fac.countries.includes('United Kingdom') && fac.cities.includes('London'), 'listFacets returns distinct values')
    assert(fac.models.includes('Dell 7420'), 'listFacets returns distinct models')
    assert(db.listAssets({ country: 'United Kingdom' }).total === 1, 'country filter works')
    assert(db.listAssets({ model: 'Dell 7420' }).total === 1, 'model filter works')
    assert(db.listAssets({ model: 'Nonexistent' }).total === 0, 'model filter excludes non-matches')
    assert(db.listAssets({ activeOnly: true }).total === 1, 'activeOnly filter works')

    // duplicate serial rejected
    let dup = false
    try { db.createAsset({ reason: 'Register fixture device', serial: 'sn-001' }) } catch { dup = true }
    assert(dup, 'duplicate serial (case-insensitive) rejected')

    let editNeedsReason = false
    try { db.editAsset(id, { city: 'Manchester' }, '') } catch { editNeedsReason = true }
    assert(editNeedsReason, 'asset edit with changes requires a reason')
    db.editAsset(id, { city: 'Manchester' }, 'Correct office city')
    assert(db.getAsset(id).asset.city === 'Manchester', 'asset edit with reason succeeds')

    // assign requires In stock -> works
    db.assign(id, { notes: 'Fixture handover', assignee: 'Priya', assigned_date: '2024-02-01' })
    let g = db.getAsset(id)
    assert(g.asset.status === 'Assigned' && g.asset.assignee === 'Priya', 'assign sets status+assignee')
    assert(g.history.length === 1 && g.history[0].return_date === null, 'open history row created')

    // edit current assignment without creating a new history period
    let assignmentEditNeedsReason = false
    try { db.editCurrentAssignment(id, { assignee: 'Priya Sharma' }, '') } catch { assignmentEditNeedsReason = true }
    assert(assignmentEditNeedsReason, 'assignment edit with changes requires a reason')
    db.editCurrentAssignment(id, {
      assignee: 'Priya Sharma',
      assignee_email: 'priya@example.com',
      assigned_date: '2024-02-02'
    }, 'Correct assigned user')
    g = db.getAsset(id)
    assert(g.asset.assignee === 'Priya Sharma' && g.asset.assignee_email === 'priya@example.com', 'edit current assignment updates asset row')
    assert(g.history.length === 1 && g.history[0].assignee === 'Priya Sharma' && g.history[0].assigned_date === '2024-02-02', 'edit current assignment updates open history row')
    assert(g.audit.some(e => e.action === 'edit reason' && e.new_value === 'Correct assigned user'), 'edit reason is audited')

    // cannot assign again while assigned
    let blocked = false
    try { db.assign(id, { notes: 'Fixture handover', assignee: 'X' }) } catch { blocked = true }
    assert(blocked, 'cannot assign an already-assigned asset')

    // return -> back to stock, history closed
    db.returnAsset(id, { return_date: '2024-03-01', notes: 'ok' })
    g = db.getAsset(id)
    assert(g.asset.status === 'In stock' && !g.asset.assignee, 'return -> In stock, no assignee')
    assert(g.history[0].return_date === '2024-03-01', 'history row closed with return date')

    // repair requires a note
    let needNote = false
    try { db.changeStatus(id, 'In repair', {}) } catch { needNote = true }
    assert(needNote, 'repair requires a note')
    db.changeStatus(id, 'In repair', { notes: 'screen' })
    assert(db.getAsset(id).asset.status === 'In repair', 'in repair set')

    // back to stock then retire
    db.returnToStock(id, { notes: 'Fixture handover',})
    db.changeStatus(id, 'Retired', { notes: 'EoL' })
    assert(db.getAsset(id).asset.status === 'Retired', 'retired set')

    // retired cannot be assigned (must pass through In stock)
    let retBlock = false
    try { db.assign(id, { notes: 'Fixture handover', assignee: 'Y' }) } catch { retBlock = true }
    assert(retBlock, 'retired asset cannot be directly assigned')

    // counts — retired is excluded from the "active" total
    const c = db.counts()
    assert(c.total === 1 && c.byStatus['Retired'] === 1, 'counts reflect one retired asset')
    assert(c.active === 0, 'active count excludes retired')

    // audit trail recorded multiple events
    assert(db.getAsset(id).audit.length >= 6, 'audit trail has events')

    // excel export round-trips to a file
    const xlsxPath = path.join(tmp, 'reg.xlsx')
    const res = excel.exportRegister(xlsxPath, {})
    assert(fs.existsSync(xlsxPath) && res.count === 1, 'register xlsx written')
    const exportedAssets = () => XLSX.utils.sheet_to_json(XLSX.readFile(xlsxPath).Sheets.Assets, { defval: '' })
    const retired = exportedAssets()[0]
    assert(retired['Assigned date source'] === '', 'unassigned asset has no date source')
    assert(retired['Assigned date'] === '' && !('Last updated' in retired), 'returned assignment date not exported')
    const nextId = db.createAsset({ reason: 'Register fixture device', serial: 'REPORT-2', type: 'MacBook' })
    db.assign(nextId, { notes: 'Fixture handover', assignee: 'First user', assigned_date: '2024-01-03' })
    db.returnAsset(nextId, { notes: 'Fixture handover', return_date: '2024-01-08' })
    db.assign(nextId, { notes: 'Fixture handover', assignee: 'Current user', assigned_date: '2024-03-12' })
    db.editAsset(nextId, { city: 'Pune' }, 'Correct office')
    excel.exportRegister(xlsxPath, { city: 'Pune' })
    const report = exportedAssets()
    assert(report[0]['Assigned date source'] === 'Recorded handover date', 'manual handover labelled in workbook')
    assert(report.length === 1 && report[0]['Assigned to'] === 'Current user' &&
      report[0]['Assigned date'] === '2024-03-12', 'filtered register exports current assignment start, not last edit')

    // template + import preview
    const tmplPath = path.join(tmp, 'tmpl.xlsx')
    excel.writeTemplate(tmplPath)
    assert(fs.existsSync(tmplPath), 'template written')
    const tmplBook = XLSX.readFile(tmplPath)
    const tmplHeaders = XLSX.utils.sheet_to_json(tmplBook.Sheets[tmplBook.SheetNames[0]], { header: 1 })[0]
    assert(tmplHeaders.includes('Management system (Jamf/Intune/None)'), 'stock template includes management system')

    const assignedTmplPath = path.join(tmp, 'assigned-template.xlsx')
    excel.writeAssignedTemplate(assignedTmplPath)
    const assignedTmplBook = XLSX.readFile(assignedTmplPath)
    const assignedTmplHeaders = XLSX.utils.sheet_to_json(
      assignedTmplBook.Sheets[assignedTmplBook.SheetNames[0]], { header: 1 }
    )[0]
    assert(assignedTmplHeaders.includes('Management system (Jamf/Intune/None)'), 'assigned template includes management system')

    // --- bulk import upsert ---
    db.createAsset({ reason: 'Register fixture device', serial: 'IMP-1', type: 'Windows Laptop', make_model: 'Dell 5440', city: 'Paris', country: 'France' })
    const impPath = path.join(tmp, 'imp.xlsx')
    const iwb = XLSX.utils.book_new()
    const iws = XLSX.utils.aoa_to_sheet([
      ['Serial number', 'Type', 'Make / model', 'City', 'Country', 'Onboard date', 'Notes'],
      ['IMP-1', 'Windows Laptop', '', 'Berlin', 'Germany', '', ''],        // existing -> update city/country
      ['IMP-NEW', 'Windows Desktop', 'Dell OptiPlex', 'Berlin', 'Germany', '', '']  // new
    ])
    XLSX.utils.book_append_sheet(iwb, iws, 'Assets')
    XLSX.writeFile(iwb, impPath)

    const prev = excel.previewImport(impPath)
    assert(prev.newCount === 1 && prev.updateCount === 1, 'preview: 1 new, 1 update')
    const updRow = prev.rows.find(r => r.serial === 'IMP-1')
    assert(updRow.mode === 'update' && updRow.changes.includes('city') && updRow.changes.includes('country'), 'update row flags city/country changes')

    const impRes = excel.confirmImport(prev.rows)
    assert(impRes.inserted === 1 && impRes.updated === 1, 'import: 1 inserted, 1 updated')
    const imp1 = db._db().prepare("SELECT * FROM assets WHERE serial='IMP-1'").get()
    assert(imp1.city === 'Berlin' && imp1.country === 'Germany' && imp1.make_model === 'Dell 5440', 'existing asset updated; blank model left untouched')

    // re-importing the same sheet now changes nothing
    const prev2 = excel.previewImport(impPath)
    assert(prev2.updateCount === 0 && prev2.newCount === 0 && prev2.unchangedCount === 2, 're-import: both rows unchanged')

    // --- assigned-devices import (user, email, primary + additional serial) ---
    // IMP-1 already exists and is in stock; AS-NEW + AS-EXTRA are new.
    const aPath = path.join(tmp, 'assigned.xlsx')
    const awb = XLSX.utils.book_new()
    const aws = XLSX.utils.aoa_to_sheet([
      ['User name', 'Mail ID', 'Serial number', 'Day when system is assigned', 'Type', 'Make / model', 'City', 'Country', 'Onboard date', 'Additional device serial number', 'Additional device type', 'Additional device make / model'],
      ['Asha Khan', 'asha@co.com', 'IMP-1', new Date(Date.UTC(2025, 0, 5)), 'Windows Laptop', 'Dell 5450', 'Mumbai', 'India', '2024-12-20', 'AS-EXTRA', 'Windows Desktop', 'Dell OptiPlex'],
      ['Ben Lee', 'ben@co.com', 'AS-NEW', '2025-02-01', 'Windows Laptop', 'HP EliteBook 840', 'Pune', 'India', '2025-01-20', '', '', '']
    ])
    XLSX.utils.book_append_sheet(awb, aws, 'Assigned')
    XLSX.writeFile(awb, aPath)

    const ap = excel.previewAssignedImport(aPath, 'Windows Laptop', 'Windows Desktop')
    assert(ap.assignCount === 1, 'assigned preview: 1 existing in-stock to assign (IMP-1)')
    assert(ap.newCount === 2, 'assigned preview: 2 new (AS-EXTRA, AS-NEW)')
    assert(ap.detailUpdateCount === 1, 'assigned preview: existing asset details will update')
    assert(ap.rows.find(r => r.serial === 'IMP-1').assignee === 'Asha Khan', 'primary serial maps to user')
    assert(ap.rows.find(r => r.serial === 'IMP-1').date === '2025-01-05', 'Excel date cells normalize to YYYY-MM-DD')
    assert(ap.rows.find(r => r.serial === 'AS-EXTRA').type === 'Windows Desktop', 'additional serial uses the selected additional type')
    assert(ap.rows.find(r => r.serial === 'AS-EXTRA').make_model === 'Dell OptiPlex', 'additional serial maps additional model')

    const ares = excel.confirmAssignedImport(ap.rows)
    assert(ares.created === 2 && ares.updated === 1 && (ares.assigned + ares.reassigned) === 3, 'assigned import: 2 created, 1 updated, 3 assigned')
    const imp1b = db._db().prepare("SELECT * FROM assets WHERE serial='IMP-1'").get()
    assert(imp1b.status === 'Assigned' && imp1b.assignee === 'Asha Khan' && imp1b.assignee_email === 'asha@co.com', 'IMP-1 now assigned with email')
    assert(imp1b.make_model === 'Dell 5450' && imp1b.city === 'Mumbai' && imp1b.country === 'India', 'assigned import updates existing asset details')
    const extra = db._db().prepare("SELECT * FROM assets WHERE serial='AS-EXTRA'").get()
    assert(extra.type === 'Windows Desktop' && extra.make_model === 'Dell OptiPlex' && extra.city === 'Mumbai' && extra.country === 'India', 'assigned import creates extra asset with details')

    const indiaCounts = db.counts({ country: 'India' })
    assert(indiaCounts.total === 3 && indiaCounts.active === 3 && indiaCounts.byStatus.Assigned === 3,
      'dashboard counts follow the country filter')
    const ashaCounts = db.counts({ search: 'Asha Khan' })
    assert(ashaCounts.total === 2 && ashaCounts.byStatus.Assigned === 2,
      'dashboard counts follow the search filter')
    const statusIndependentCounts = db.counts({ country: 'India', status: 'In stock', activeOnly: true })
    assert(statusIndependentCounts.total === 3 && statusIndependentCounts.byStatus.Assigned === 3,
      'dashboard counts ignore the selected status card')

    const apAgain = excel.previewAssignedImport(aPath, 'Windows Laptop', 'Windows Desktop')
    assert(apAgain.unchangedCount === 3 && apAgain.reassignCount === 0, 're-importing same assigned sheet is unchanged')

    // Explicit Jamf management on an assigned import is stored and creates a
    // pending assignment verification for the next read-only Jamf sync.
    const jamfAssignedPath = path.join(tmp, 'assigned-jamf.xlsx')
    const jamfAssignedBook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(jamfAssignedBook, XLSX.utils.aoa_to_sheet([
      ['User name', 'Mail ID', 'Serial number', 'Day when system is assigned', 'Type', 'Management system'],
      ['Dina Fox', 'dina@co.com', 'AS-JAMF', '2025-04-01', 'MacBook', 'Jamf']
    ]), 'Assigned')
    XLSX.writeFile(jamfAssignedBook, jamfAssignedPath)
    const jamfAssignedPreview = excel.previewAssignedImport(jamfAssignedPath, 'Windows Laptop', 'Windows Desktop')
    excel.confirmAssignedImport(jamfAssignedPreview.rows)
    const jamfAssigned = db._db().prepare("SELECT * FROM assets WHERE serial = 'AS-JAMF'").get()
    assert(jamfAssigned.management_system === 'Jamf', 'assigned import stores Jamf management system')
    const blankCountryAssets = db.listAssets({ country: '__blank__' }).rows
    assert(blankCountryAssets.some((item) => item.serial === 'AS-JAMF') &&
      blankCountryAssets.every((item) => !String(item.country || '').trim()),
    'blank-only country filter returns only assets without a country')
    const blankCountryCounts = db.counts({ country: '__blank__' })
    assert(blankCountryCounts.total === blankCountryAssets.length,
      'dashboard counts follow the blank-country filter')
    const jamfCounts = db.counts({ management_system: 'Jamf' })
    assert(jamfCounts.total === 1 && jamfCounts.byStatus.Assigned === 1,
      'dashboard counts follow the management-system filter')
    assert(db._db().prepare(
      "SELECT COUNT(*) count FROM jamf_change_requests WHERE serial = 'AS-JAMF' AND action = 'ASSIGN'"
    ).get().count === 1, 'assigned Jamf import creates one verification request')

    // reassigning IMP-1 to a different user via import closes the old assignment
    const a2Path = path.join(tmp, 'assigned2.xlsx')
    const a2wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(a2wb, XLSX.utils.aoa_to_sheet([
      ['User name', 'Mail ID', 'Serial number', 'Date', 'Additional serial number'],
      ['Carl Diaz', 'carl@co.com', 'IMP-1', '2025-03-01', '']
    ]), 'Assigned')
    XLSX.writeFile(a2wb, a2Path)
    const ap2 = excel.previewAssignedImport(a2Path, 'Windows Laptop')
    assert(ap2.reassignCount === 1, 'preview flags reassignment of already-assigned IMP-1')
    excel.confirmAssignedImport(ap2.rows)
    const hist = db.getAsset(imp1b.id).history
    assert(hist.length >= 2 && hist[0].assignee === 'Carl Diaz' && hist.some(h => h.assignee === 'Asha Khan' && h.return_date), 'old assignment closed, new one open')

    const migrationPath = path.join(tmp, 'legacy-types.db')
    const checkId = db.createAsset({serial:'RULE-CHECK',reason:'Receive new laptop'})
    const unchanged = (call, msg) => {
      const before = JSON.stringify(db.getAsset(checkId))
      require('node:assert/strict').throws(call, msg)
      assert(JSON.stringify(db.getAsset(checkId)) === before, 'rejected write leaves record and audit unchanged')
    }
    require('node:assert/strict').throws(()=>db.createAsset({serial:'NO-REASON'}), /reason/)
    unchanged(()=>db.changeStatus(checkId,'Assigned',{notes:'Try status change'}), /Assign or Return/)
    unchanged(()=>db.assign(checkId,{assignee:' ',notes:'Handover'}), /who the asset/)
    unchanged(()=>db.assign(checkId,{assignee:'User',notes:'  '}), /reason/)
    unchanged(()=>db.editAsset(checkId,{city:'Test'}), /reason/)
    db.assign(checkId,{assignee:'User',notes:'New joiner'})
    unchanged(()=>db.editCurrentAssignment(checkId,{assignee:'Other'}), /reason/)
    unchanged(()=>db.returnAsset(checkId,{}), /reason/)
    assert(db.getAsset(checkId).audit.some(e=>e.new_value==='New joiner' && e.field==='reason'), 'assign reason recorded')
    db.changeStatus(checkId,'In repair',{notes:'Broken screen'})
    unchanged(()=>db.returnToStock(checkId,{}), /reason/)
    const sourceId = db.createAsset({ reason: 'Register fixture device',serial:'REPORT-SOURCE'})
    db.importAssign(sourceId, {assignee:'Spreadsheet user'})
    db.editCurrentAssignment(sourceId, {assignee:'Corrected spelling'}, 'Name only')
    excel.exportRegister(xlsxPath, {search:'REPORT-SOURCE'})
    assert(exportedAssets()[0]['Assigned date source'] === 'Import date', 'fallback import date survives name correction')
    db.editCurrentAssignment(sourceId, {assignee:'Corrected spelling',assigned_date:'2024-01-01'}, 'Actual handover confirmed')
    excel.exportHistory(xlsxPath)
    const historyRows = XLSX.utils.sheet_to_json(XLSX.readFile(xlsxPath).Sheets['Assignment history'])
    assert(historyRows.find(r=>r['Serial number']==='REPORT-SOURCE')['Assigned date source']==='Recorded handover date',
      'history workbook labels manually corrected date')
    const timelineId = db.createAsset({ reason: 'Register fixture device',serial:'TIMELINE'})
    const rejectTimeline = (action, message) => {
      const before = JSON.stringify(db.getAsset(timelineId))
      require('node:assert/strict').throws(action, message)
      assert(JSON.stringify(db.getAsset(timelineId)) === before, 'rejected date leaves asset, audit and history intact')
    }
    db.assign(timelineId, { notes: 'Fixture handover',assignee:'First', assigned_date:'2024-02-29'})
    rejectTimeline(() => db.returnAsset(timelineId, { notes: 'Fixture handover',return_date:'2024-02-28'}), /current assignment date/)
    rejectTimeline(() => db.importAssign(timelineId, {assignee:'Next',assigned_date:'2024-02-28'}), /current assignment date/)
    db.returnAsset(timelineId, { notes: 'Fixture handover',return_date:'2024-02-29'})
    rejectTimeline(() => db.assign(timelineId, { notes: 'Fixture handover',assignee:'Next',assigned_date:'2024-02-28'}), /previous return date/)
    db.assign(timelineId, { notes: 'Fixture handover',assignee:'Next',assigned_date:'2024-02-29'})
    const correctStart = date => db.saveAssetEdit({id:timelineId,revision:db.getAsset(timelineId).asset.edit_revision,
      fields:{city:'Pune'},assignment:{assignee:'Next',assigned_date:date},reason:'Correct handover date'})
    rejectTimeline(() => correctStart('2024-02-28'), /previous return date/)
    rejectTimeline(() => correctStart('2024-02-30'), /valid date/)
    assert(correctStart('2024-03-02').ok && correctStart('2024-02-29').ok, 'backdated correction allowed up to previous return')
    db.importAssign(timelineId, {assignee:'Third',assigned_date:'2024-02-29'})
    assert(db.getAsset(timelineId).history.length === 3, 'same-day return, assignment and import retain separate periods')
    const sharedId = db.createAsset({ reason: 'Register fixture device',serial:'SHARED-EDIT', city:'London'})
    db.assign(sharedId, { notes: 'Fixture handover',assignee:'Initial user', assigned_date:'2025-01-01'})
    const editor = () => ({id:sharedId, revision:db.getAsset(sharedId).asset.edit_revision,
      fields:{city:'Pune'}, assignment:{assignee:'Corrected user', assigned_date:'2025-01-01'}, reason:'Verified details'})
    const first = editor(), second = editor()
    const baseline = JSON.stringify(db.getAsset(sharedId))
    let rejected = false
    try { db.saveAssetEdit({...first, assignment:{assignee:''}}) } catch { rejected = true }
    assert(rejected && JSON.stringify(db.getAsset(sharedId)) === baseline,
      'failed assignment also rolls back device fields, revision and audit records')
    assert(db.saveAssetEdit(first).ok, 'combined save succeeds')
    const committed = db.getAsset(sharedId)
    assert(committed.asset.city === 'Pune' && committed.history[0].assignee === 'Corrected user', 'both parts committed')
    assert(db.saveAssetEdit({...second,fields:{city:'Berlin'}}).conflict &&
      JSON.stringify(db.getAsset(sharedId)) === JSON.stringify(committed), 'stale save leaves first edit intact')
    assert(db.saveAssetEdit({...editor(),fields:{city:'Berlin'},assignment:null}).ok, 'fresh edit after reload succeeds')
    const beforeReturn = editor()
    db.returnAsset(sharedId,{ notes: 'Fixture handover',})
    assert(db.saveAssetEdit(beforeReturn).conflict, 'return also invalidates an open edit')
    // Fail partway through individual test devices, after an earlier write.
    const guard = db.createAsset({ reason: 'Register fixture device', serial: 'ATOMIC-MIDDLE', city: 'Before' })
    const original = db.getAsset(guard)
    const workbook = (file, data) => {
      const book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(data), 'Import')
      XLSX.writeFile(book, file)
    }
    const mixedPath = path.join(tmp, 'mixed.xlsx')
    workbook(mixedPath, [['Serial number','User name','City'], ['ATOMIC-FIRST','First','A'], [],
      ['ATOMIC-MIDDLE','Second','B'], ['ATOMIC-NEW-FAIL','Third','C'], ['ATOMIC-LAST','Last','D'],
      ['', 'Missing serial', 'E']])
    const mixed = excel.previewAssignedImport(mixedPath)
    db._db().exec(`CREATE TEMP TRIGGER test_reject_assignment BEFORE INSERT ON assignment_history
      WHEN (SELECT serial FROM assets WHERE id=NEW.asset_id) IN ('ATOMIC-MIDDLE','ATOMIC-NEW-FAIL')
      BEGIN SELECT RAISE(ABORT, 'Assignment rejected in test'); END`)
    const outcome = excel.confirmAssignedImport(mixed.rows)
    assert(outcome.applied === 2 && outcome.created === 2 && outcome.assigned === 2 && outcome.updated === 0, 'only committed assignments counted')
    assert(outcome.failures.length === 3 && outcome.failures[0].line === 4 &&
      outcome.failures[0].serial === 'ATOMIC-MIDDLE' && outcome.failures[0].reason.includes('Assignment rejected') &&
      outcome.failures[2].line === 7 && outcome.failures[2].reason.includes('missing serial'), 'Excel lines, serials and reasons returned')
    assert(JSON.stringify(db.getAsset(guard)) === JSON.stringify(original), 'failed device, audit and history unchanged')
    assert(!db.listAssets({ search:'ATOMIC-NEW-FAIL' }).total && db.listAssets({ search:'ATOMIC-LAST' }).rows[0].status === 'Assigned',
      'failed creation rolled back and later valid row assigned')
    workbook(mixedPath, [['Serial number','City'], ['STOCK-FIRST','A'], ['ATOMIC-MIDDLE','New city'], ['STOCK-LAST','D']])
    const stock = excel.previewImport(mixedPath)
    db._db().exec(`CREATE TEMP TRIGGER test_reject_audit BEFORE INSERT ON audit_log
      WHEN NEW.serial='ATOMIC-MIDDLE' AND NEW.action='edited' BEGIN SELECT RAISE(ABORT, 'Audit rejected in test'); END`)
    const stockResult = excel.confirmImport(stock.rows)
    assert(stockResult.applied === 2 && stockResult.inserted === 2 && stockResult.updated === 0 &&
      stockResult.failures[0].serial === 'ATOMIC-MIDDLE' && stockResult.failures[0].reason.includes('Audit rejected'), 'stock import isolates failed update')
    assert(JSON.stringify(db.getAsset(guard)) === JSON.stringify(original), 'stock update rolled back when audit failed')
    db._db().exec('DROP TRIGGER test_reject_audit')
    db.editAsset(guard, { city:'Edited after preview' }, 'Test concurrent change')
    assert(excel.confirmImport([stock.rows[1]]).failures[0].reason.includes('since preview') &&
      db.getAsset(guard).asset.city === 'Edited after preview', 'stale update cannot overwrite a newer edit')
    db.init(migrationPath, 'tester')
    const mac = db.createAsset({ reason: 'Register fixture device', serial: 'LEGACY-MAC', management_system: 'Jamf' })
    const win = db.createAsset({ reason: 'Register fixture device', serial: 'LEGACY-PC', management_system: 'Intune' })
    db._db().prepare('UPDATE assets SET type = ? WHERE id = ?').run('Laptop', mac)
    db._db().prepare('UPDATE assets SET type = ? WHERE id = ?').run('Unknown', win)
    db.init(migrationPath, 'tester')
    assert(db.getAsset(mac).asset.type === 'MacBook' && db.getAsset(win).asset.type === 'Windows Laptop', 'legacy types migrate by source')
    db.editAsset(win, {type: 'Windows VM'}, 'Reviewed hardware')
    db._db().prepare("UPDATE assets SET status='Needs review' WHERE id=?").run(mac)
    const old = db.createAsset({ reason: 'Register fixture device',serial:'LEGACY-UNKNOWN'})
    db.assign(old, { notes: 'Fixture handover',assignee:'Older user'})
    db._db().exec('ALTER TABLE assignment_history DROP COLUMN date_source')
    db._db().prepare("UPDATE assets SET status='Needs review', assignee_email='legacy@example.test' WHERE id=?").run(win)
    db.init(migrationPath, 'tester')
    assert(db.getAsset(mac).asset.status === 'In stock' && !db.getAsset(mac).history.length, 'no assignee goes to stock')
    excel.exportRegister(xlsxPath, {search:'LEGACY-UNKNOWN'})
    assert(exportedAssets()[0]['Assigned date source'] === 'Unknown', 'ambiguous legacy dates not inferred from matching days')
    assert(db.getAsset(win).asset.status === 'Assigned' && db.getAsset(win).history.length === 1, 'email-only legacy assignment is preserved')
    db.init(migrationPath, 'tester')
    assert(db.getAsset(win).history.length === 1, 'restarting does not duplicate assignment')
    assert(db.getAsset(win).asset.type === 'Windows VM', 'reopening preserves manually classified VMs')
    console.log('SMOKE OK — all assertions passed')
    app.exit(0)
  } catch (e) {
    console.error(e.stack || String(e))
    app.exit(1)
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
})
