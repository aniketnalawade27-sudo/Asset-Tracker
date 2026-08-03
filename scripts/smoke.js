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
    const id = db.createAsset({ serial: 'SN-001', type: 'Laptop', make_model: 'Dell 7420', onboard_date: '2024-01-01', city: 'London', country: 'United Kingdom' })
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
    try { db.createAsset({ serial: 'sn-001' }) } catch { dup = true }
    assert(dup, 'duplicate serial (case-insensitive) rejected')

    let editNeedsReason = false
    try { db.editAsset(id, { city: 'Manchester' }, '') } catch { editNeedsReason = true }
    assert(editNeedsReason, 'asset edit with changes requires a reason')
    db.editAsset(id, { city: 'Manchester' }, 'Correct office city')
    assert(db.getAsset(id).asset.city === 'Manchester', 'asset edit with reason succeeds')

    // assign requires In stock -> works
    db.assign(id, { assignee: 'Priya', assigned_date: '2024-02-01' })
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
    try { db.assign(id, { assignee: 'X' }) } catch { blocked = true }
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
    db.returnToStock(id, {})
    db.changeStatus(id, 'Retired', { notes: 'EoL' })
    assert(db.getAsset(id).asset.status === 'Retired', 'retired set')

    // retired cannot be assigned (must pass through In stock)
    let retBlock = false
    try { db.assign(id, { assignee: 'Y' }) } catch { retBlock = true }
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
    db.createAsset({ serial: 'IMP-1', type: 'Laptop', make_model: 'Dell 5440', city: 'Paris', country: 'France' })
    const impPath = path.join(tmp, 'imp.xlsx')
    const iwb = XLSX.utils.book_new()
    const iws = XLSX.utils.aoa_to_sheet([
      ['Serial number', 'Type', 'Make / model', 'City', 'Country', 'Onboard date', 'Notes'],
      ['IMP-1', 'Laptop', '', 'Berlin', 'Germany', '', ''],        // existing -> update city/country
      ['IMP-NEW', 'Monitor', 'Dell U2723', 'Berlin', 'Germany', '', '']  // new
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
      ['Asha Khan', 'asha@co.com', 'IMP-1', new Date(Date.UTC(2025, 0, 5)), 'Laptop', 'Dell 5450', 'Mumbai', 'India', '2024-12-20', 'AS-EXTRA', 'Monitor', 'Dell P2422H'],
      ['Ben Lee', 'ben@co.com', 'AS-NEW', '2025-02-01', 'Laptop', 'HP EliteBook 840', 'Pune', 'India', '2025-01-20', '', '', '']
    ])
    XLSX.utils.book_append_sheet(awb, aws, 'Assigned')
    XLSX.writeFile(awb, aPath)

    const ap = excel.previewAssignedImport(aPath, 'Laptop', 'Monitor')
    assert(ap.assignCount === 1, 'assigned preview: 1 existing in-stock to assign (IMP-1)')
    assert(ap.newCount === 2, 'assigned preview: 2 new (AS-EXTRA, AS-NEW)')
    assert(ap.detailUpdateCount === 1, 'assigned preview: existing asset details will update')
    assert(ap.rows.find(r => r.serial === 'IMP-1').assignee === 'Asha Khan', 'primary serial maps to user')
    assert(ap.rows.find(r => r.serial === 'IMP-1').date === '2025-01-05', 'Excel date cells normalize to YYYY-MM-DD')
    assert(ap.rows.find(r => r.serial === 'AS-EXTRA').type === 'Monitor', 'additional serial uses the selected additional type')
    assert(ap.rows.find(r => r.serial === 'AS-EXTRA').make_model === 'Dell P2422H', 'additional serial maps additional model')

    const ares = excel.confirmAssignedImport(ap.rows)
    assert(ares.created === 2 && ares.updated === 1 && (ares.assigned + ares.reassigned) === 3, 'assigned import: 2 created, 1 updated, 3 assigned')
    const imp1b = db._db().prepare("SELECT * FROM assets WHERE serial='IMP-1'").get()
    assert(imp1b.status === 'Assigned' && imp1b.assignee === 'Asha Khan' && imp1b.assignee_email === 'asha@co.com', 'IMP-1 now assigned with email')
    assert(imp1b.make_model === 'Dell 5450' && imp1b.city === 'Mumbai' && imp1b.country === 'India', 'assigned import updates existing asset details')
    const extra = db._db().prepare("SELECT * FROM assets WHERE serial='AS-EXTRA'").get()
    assert(extra.type === 'Monitor' && extra.make_model === 'Dell P2422H' && extra.city === 'Mumbai' && extra.country === 'India', 'assigned import creates extra asset with details')

    const indiaCounts = db.counts({ country: 'India' })
    assert(indiaCounts.total === 3 && indiaCounts.active === 3 && indiaCounts.byStatus.Assigned === 3,
      'dashboard counts follow the country filter')
    const ashaCounts = db.counts({ search: 'Asha Khan' })
    assert(ashaCounts.total === 2 && ashaCounts.byStatus.Assigned === 2,
      'dashboard counts follow the search filter')
    const statusIndependentCounts = db.counts({ country: 'India', status: 'In stock', activeOnly: true })
    assert(statusIndependentCounts.total === 3 && statusIndependentCounts.byStatus.Assigned === 3,
      'dashboard counts ignore the selected status card')

    const apAgain = excel.previewAssignedImport(aPath, 'Laptop', 'Monitor')
    assert(apAgain.unchangedCount === 3 && apAgain.reassignCount === 0, 're-importing same assigned sheet is unchanged')

    // Explicit Jamf management on an assigned import is stored and creates a
    // pending assignment verification for the next read-only Jamf sync.
    const jamfAssignedPath = path.join(tmp, 'assigned-jamf.xlsx')
    const jamfAssignedBook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(jamfAssignedBook, XLSX.utils.aoa_to_sheet([
      ['User name', 'Mail ID', 'Serial number', 'Day when system is assigned', 'Type', 'Management system'],
      ['Dina Fox', 'dina@co.com', 'AS-JAMF', '2025-04-01', 'Laptop', 'Jamf']
    ]), 'Assigned')
    XLSX.writeFile(jamfAssignedBook, jamfAssignedPath)
    const jamfAssignedPreview = excel.previewAssignedImport(jamfAssignedPath, 'Laptop', 'Monitor')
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
    const ap2 = excel.previewAssignedImport(a2Path, 'Laptop')
    assert(ap2.reassignCount === 1, 'preview flags reassignment of already-assigned IMP-1')
    excel.confirmAssignedImport(ap2.rows)
    const hist = db.getAsset(imp1b.id).history
    assert(hist.length >= 2 && hist[0].assignee === 'Carl Diaz' && hist.some(h => h.assignee === 'Asha Khan' && h.return_date), 'old assignment closed, new one open')

    console.log('SMOKE OK — all assertions passed')
    app.exit(0)
  } catch (e) {
    console.error(e.stack || String(e))
    app.exit(1)
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
})
