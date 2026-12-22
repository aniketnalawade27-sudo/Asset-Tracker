'use strict'

const { app } = require('electron')
const fs = require('fs')
const os = require('os')
const path = require('path')
const db = require('../electron/db')
const jamf = require('../electron/jamf')
const jamfClient = require('../electron/jamfClient')

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT FAILED: ${message}`)
}

function asset(serial, status = 'In stock', user = null, email = null) {
  const id = db.createAsset({ reason: 'Register fixture device',
    serial, type: 'MacBook', make_model: 'MacBook Pro', city: 'London', country: 'United Kingdom'
  })
  if (status === 'Assigned') {
    db.assign(id, { notes: 'Fixture handover', assignee: user, assignee_email: email, assigned_date: '2026-07-10' })
  }
  db._db().prepare(`UPDATE assets SET management_system = 'Jamf' WHERE id = ?`).run(id)
  return db._db().prepare(`SELECT * FROM assets WHERE id = ?`).get(id)
}

function track(item, action, values = {}) {
  return jamf.recordAssetChange({
    assetId: item.id,
    serial: item.serial,
    action,
    previousUserName: values.previousUserName,
    previousUserEmail: values.previousUserEmail,
    appUserName: item.assignee,
    appUserEmail: item.assignee_email,
    reason: values.reason || 'Smoke test change',
    actor: db.getActor(),
    appStatus: item.status,
    city: item.city,
    country: item.country
  })
}

app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assetflow-jamf-smoke-'))
  try {
    db.init(path.join(tmp, 'test.db'), 'Jamf Smoke Engineer')
    assert(jamfClient.DEFAULT_BASE_URL === 'https://thehutgroup.jamfcloud.com',
      'organization Jamf URL is configured without storing credentials')
    const clientConfig = jamfClient.configuration()
    assert(clientConfig.baseUrl === jamfClient.DEFAULT_BASE_URL,
      'Jamf configuration uses the organization URL by default')
    assert(!clientConfig.missing.includes('Jamf server URL'),
      'only API credentials remain required for authentication')
    const parsedEnv = jamfClient.parseEnv([
      '# local credentials',
      'JAMF_CLIENT_ID=test-client',
      'JAMF_CLIENT_SECRET="secret-with-#-character"'
    ].join('\n'))
    assert(parsedEnv.JAMF_CLIENT_ID === 'test-client' && parsedEnv.JAMF_CLIENT_SECRET === 'secret-with-#-character',
      'local env values are parsed as plain text')
    const mappedComputer = jamfClient.mapComputerInventoryRecord({
      id: '42',
      hardware: { serialNumber: 'MAP-1', model: 'MacBook Pro' },
      userAndLocation: { realname: 'Map User', email: 'map@example.com' }
    })
    assert(mappedComputer.serial === 'MAP-1' && mappedComputer.userName === 'Map User',
      'live Jamf computer fields map to the comparison model')
    assert(mappedComputer.city === null && mappedComputer.country === null,
      'live Jamf mapping leaves location owned by AssetFlow')

    const matching = asset('MATCH-1', 'Assigned', 'Asha Khan', 'asha@example.com')
    track(matching, 'ASSIGN')
    const mismatch = asset('MISMATCH-1', 'Assigned', 'Ben Foster', 'ben@example.com')
    track(mismatch, 'ASSIGN')
    asset('STOCK-1')
    asset('STOCK-ABSENT-1')
    asset('MISSING-1', 'Assigned', 'Carl Diaz', 'carl@example.com')
    const nonJamfId = db.createAsset({ reason: 'Register fixture device',
      serial: 'NOT-JAMF-1', type: 'Windows Laptop', make_model: 'Windows Laptop', city: 'London', country: 'United Kingdom'
    })
    db.assign(nonJamfId, {
      notes: 'Fixture handover',
      assignee: 'Casey Wood', assignee_email: 'casey@example.com', assigned_date: '2026-07-10'
    })
    const returning = asset('RETURN-1', 'Assigned', 'Taylor Green', 'taylor@example.com')
    db.returnAsset(returning.id, { notes: 'Fixture handover', return_date: '2026-07-11' })
    assert(db._db().prepare(`SELECT COUNT(*) count FROM jamf_change_requests WHERE serial = 'RETURN-1' AND action = 'REMOVE'`).get().count === 1,
      'returning a Jamf-managed Mac creates one removal verification')

    const devices = [
      { serial: 'MATCH-1', userName: 'Asha Khan', userEmail: 'asha@example.com', city: 'London', country: 'United Kingdom' },
      { serial: 'MISMATCH-1', userName: 'Priya Shah', userEmail: 'priya@example.com', city: 'London', country: 'United Kingdom' },
      { serial: 'STOCK-1', userName: 'Jordan Lee', userEmail: 'jordan@example.com', city: 'London', country: 'United Kingdom' },
      { serial: 'JAMF-ONLY-1', userName: 'Morgan Reed', userEmail: 'morgan@example.com', city: 'Berlin', country: 'Germany' }
    ]

    let overview = jamf.runSyncFromDevices(devices, { source: 'Smoke', actor: db.getActor() })
    assert(overview.deviceCount === 4, 'snapshot stores four Jamf devices')
    assert(overview.openCount === 4, 'only unresolved review items remain open')
    assert(overview.actionCount === 3, 'three items require action')
    assert(overview.readyCount === 0, 'resolved changes are removed instead of waiting to close')

    const open = jamf.listNotifications({ status: 'Open' })
    assert(open.rows.some((row) => row.kind === 'jamf_only' && row.country === 'Germany'), 'Jamf-only item carries country')
    assert(open.rows.some((row) => row.kind === 'missing_from_jamf'), 'unexpected assigned-device absence is flagged')
    assert(open.rows.some((row) => row.kind === 'jamf_assignment_for_stock'), 'in-stock conflict is flagged')
    assert(!open.rows.some((row) => row.serial === 'STOCK-ABSENT-1'), 'an absent in-stock Jamf Mac is normal')
    assert(!open.rows.some((row) => row.serial === 'NOT-JAMF-1'), 'assets not managed by Jamf are not treated as missing')
    assert(db._db().prepare("SELECT assignee FROM assets WHERE serial = 'MISMATCH-1'").get().assignee === 'Ben Foster',
      'read-only sync never changes the AssetFlow assignment')
    assert(jamf.getManagerSummary().rows.length === 1, 'daily manager summary includes only unresolved engineer change')

    assert(!open.rows.some((row) => row.current_state === 'Ready to close'),
      'resolved change notifications are absent from the review queue')
    assert(db._db().prepare(`
      SELECT COUNT(*) count FROM jamf_notifications
      WHERE kind = 'change_verification' AND status = 'Archived'
    `).get().count === 2, 'matching assignment and removal notifications are archived automatically')
    assert(db._db().prepare(`
      SELECT COUNT(*) count FROM jamf_change_requests
      WHERE verification_state = 'Confirmed' AND closed_by = 'Jamf sync'
    `).get().count === 2, 'confirmed change requests are closed automatically')
    assert(db._db().prepare(`
      SELECT COUNT(*) count FROM audit_log
      WHERE action = 'archived Jamf notification'
        AND new_value = 'Issue was resolved by the latest Jamf sync.'
    `).get().count === 2, 'automatic resolution remains in the asset audit trail')

    const legacyReady = db._db().prepare(`
      SELECT * FROM jamf_notifications
      WHERE kind = 'change_verification' AND status = 'Archived'
      ORDER BY id LIMIT 1
    `).get()
    db._db().prepare(`
      UPDATE jamf_notifications SET status = 'Open', current_state = 'Ready to close',
        closed_at = NULL, closed_by = NULL, close_reason = NULL WHERE id = ?
    `).run(legacyReady.id)
    db._db().prepare(`
      UPDATE jamf_change_requests SET closed_at = NULL, closed_by = NULL, close_reason = NULL WHERE id = ?
    `).run(legacyReady.change_request_id)
    jamf.init(db._db())
    assert(db._db().prepare(`SELECT status FROM jamf_notifications WHERE id = ?`).get(legacyReady.id).status === 'Archived',
      'startup removes resolved notifications left by an older app version')
    assert(db._db().prepare(`SELECT closed_by FROM jamf_change_requests WHERE id = ?`).get(legacyReady.change_request_id).closed_by === 'Jamf sync',
      'startup also closes the resolved change request')

    overview = jamf.runSyncFromDevices(devices, { source: 'Smoke repeat', actor: db.getActor() })
    assert(overview.openCount === 4, 'repeated sync updates existing items without duplicating them')

    jamf.runSyncFromDevices([
      ...devices,
      { serial: 'BULK-NAME', userName: 'No Email User' },
      { serial: 'BULK-EMAIL', userEmail: 'only@example.test' },
      { serial: 'BULK-STOCK', userName: '  ' }
    ], { source: 'Smoke import preview', actor: db.getActor() })
    const importPreview = db.previewJamfOnlyImport()
    assert(importPreview.newCount === 4 && importPreview.assignCount === 3 && importPreview.stockCount === 1 &&
      importPreview.rows.find(r => r.serial === 'BULK-STOCK').date === '', 'preview distinguishes assigned and stock Macs')
    assert(importPreview.missingLocationCount === 4,
      'Jamf-only preview warns about every imported record without a location')
    importPreview.rows.find((row) => row.serial === 'JAMF-ONLY-1').assignee = 'Changed in browser'
    const importResult = db.confirmJamfOnlyImport(importPreview.rows)
    assert(importResult.created === 4 && importResult.assigned === 3 && !importResult.review && !importResult.skipped,
      'missing identity fields do not skip Jamf-only Macs')
    for (const [serial, name, email] of [['BULK-NAME','No Email User',''],['BULK-EMAIL','','only@example.test'],['BULK-STOCK','','']]) {
      const a = db.listAssets({search:serial}).rows[0]
      const assigned = !!(name || email)
      assert(a.status === (assigned ? 'Assigned' : 'In stock') && (a.assignee || '') === name &&
        (a.assignee_email || '') === email && db.getAsset(a.id).history.length === Number(assigned),
        'bulk import preserves assignment fields and history for ' + serial)
      assert(db._db().prepare("SELECT status FROM jamf_notifications WHERE serial=? AND kind='jamf_only'").get(serial).status === 'Closed',
        'successful bulk import closes notification for ' + serial)
    }
    assert(db.confirmJamfOnlyImport(importPreview.rows).created === 0, 'repeat confirmation does not duplicate assets')
    const imported = db._db().prepare(`SELECT * FROM assets WHERE serial = 'JAMF-ONLY-1'`).get()
    assert(imported.status === 'Assigned' && imported.management_system === 'Jamf',
      'imported Jamf-only Mac is assigned and marked Jamf-managed')
    assert(db.getAsset(imported.id).history[0].date_source === 'Import date', 'bulk Jamf uses import date')
    assert(db.getAsset(imported.id).audit.some(e=>e.action==='assignment import reason' && e.new_value.includes('Jamf inventory')), 'assignment audit identifies Jamf import')
    assert(db._db().prepare("SELECT 1 FROM audit_log WHERE action='Jamf sync' AND field='reason' AND length(new_value)>0").get(), 'sync records comparison reason')
    assert(imported.assignee === 'Morgan Reed' && imported.assignee_email === 'morgan@example.com',
      'import uses the current Jamf snapshot instead of editable preview values')
    assert(imported.city == null && imported.country == null,
      'Jamf-only import leaves location empty for AssetFlow')
    assert(db._db().prepare(
      `SELECT COUNT(*) count FROM jamf_change_requests WHERE serial = 'JAMF-ONLY-1'`
    ).get().count === 0, 'initial Jamf import does not create a manager change request')
    assert(db._db().prepare(
      `SELECT status FROM jamf_notifications WHERE kind = 'jamf_only' AND serial = 'JAMF-ONLY-1' ORDER BY id DESC LIMIT 1`
    ).get().status === 'Closed', 'successful import closes its Jamf-only notification')
    assert(db._db().prepare(
      `SELECT COUNT(*) count FROM audit_log WHERE asset_id = ? AND action = 'closed Jamf notification'`
    ).get(imported.id).count === 1, 'notification closure is attached to the imported asset audit trail')

    const resolvedAsset = asset('RESOLVED-1', 'Assigned', 'Old User', 'old@example.com')
    const resolvedDevices = [
      ...devices,
      { serial: 'JAMF-INCOMPLETE-1', model: 'MacBook Air', userName: 'No Email User' },
      { serial: 'RESOLVED-1', userName: 'Current User', userEmail: 'current@example.com' }
    ]
    jamf.runSyncFromDevices(resolvedDevices, { source: 'Smoke stale notification', actor: db.getActor() })
    const staleOriginal = db._db().prepare(`
      SELECT * FROM jamf_notifications
      WHERE serial = 'RESOLVED-1' AND kind = 'assignment_mismatch' AND status = 'Open'
    `).get()
    assert(staleOriginal, 'a current assignment mismatch creates an open notification')

    db._db().prepare(`
      UPDATE assets SET assignee = 'Current User', assignee_email = 'current@example.com' WHERE id = ?
    `).run(resolvedAsset.id)
    jamf.runSyncFromDevices(resolvedDevices, { source: 'Smoke resolved notification', actor: db.getActor() })
    const archived = db._db().prepare(`SELECT * FROM jamf_notifications WHERE id = ?`).get(staleOriginal.id)
    assert(archived.status === 'Archived', 'a mismatch absent from the latest sync is archived automatically')
    assert(!jamf.listNotifications({ status: 'All' }).rows.some((row) => row.id === staleOriginal.id),
      'archived notifications are hidden even from the All notification filter')
    assert(db._db().prepare(`
      SELECT COUNT(*) count FROM audit_log
      WHERE asset_id = ? AND action = 'archived Jamf notification'
    `).get(resolvedAsset.id).count === 1, 'automatic notification cleanup remains in the asset audit trail')

    db._db().prepare(`
      UPDATE assets SET assignee = 'Old User', assignee_email = 'old@example.com' WHERE id = ?
    `).run(resolvedAsset.id)
    jamf.runSyncFromDevices(resolvedDevices, { source: 'Smoke recurring mismatch', actor: db.getActor() })
    const recurring = db._db().prepare(`
      SELECT * FROM jamf_notifications
      WHERE serial = 'RESOLVED-1' AND kind = 'assignment_mismatch' AND status = 'Open'
    `).get()
    assert(recurring && recurring.id !== staleOriginal.id,
      'a mismatch that returns later creates a fresh notification')

    track(resolvedAsset, 'ASSIGN', { reason: 'Second change for grouping test' })
    const groupedRows = jamf.listNotifications({ status: 'Open' }).rows
    const mismatchIndexes = groupedRows
      .map((row, index) => row.serial === 'RESOLVED-1' ? index : -1)
      .filter((index) => index >= 0)
    assert(mismatchIndexes.length === 2 && mismatchIndexes[1] === mismatchIndexes[0] + 1,
      'multiple notifications for the same device are adjacent')
    assert(groupedRows[mismatchIndexes[0]].current_state === 'Action required' &&
      groupedRows[mismatchIndexes[1]].current_state === 'Awaiting sync',
    'urgent notification appears first within a device group')

    const manualNotification = db._db().prepare(`
      SELECT * FROM jamf_notifications
      WHERE serial = 'JAMF-INCOMPLETE-1' AND kind = 'jamf_only' AND status = 'Open'
    `).get()
    const manualResult = db.createJamfOnlyAsset(manualNotification.id, {
      type: 'MacBook', management_system: 'Jamf', make_model: 'Reviewed MacBook Air',
      city: 'Pune', country: 'India', onboard_date: '2026-07-01', notes: 'Reviewed before adding.',
      assign_now: true,
      assignee: 'No Email User', assignee_email: 'provided@example.com', assigned_date: '2026-07-15',
      assignment_notes: 'Assignment reviewed in AssetFlow.'
    })
    const manuallyAdded = db._db().prepare(`SELECT * FROM assets WHERE id = ?`).get(manualResult.id)
    assert(manuallyAdded.serial === 'JAMF-INCOMPLETE-1' && manuallyAdded.status === 'Assigned' &&
      manuallyAdded.management_system === 'Jamf',
    'reviewed Jamf-only Mac is created, assigned, and marked as Jamf-managed')
    assert(manuallyAdded.make_model === 'Reviewed MacBook Air' && manuallyAdded.city === 'Pune' &&
      manuallyAdded.country === 'India' && manuallyAdded.assignee_email === 'provided@example.com',
    'reviewed device and user edits are saved')
    assert(db._db().prepare(`SELECT status FROM jamf_notifications WHERE id = ?`).get(manualNotification.id).status === 'Closed',
      'saving the reviewed Mac closes its Jamf-only notification')
    assert(db._db().prepare(`SELECT COUNT(*) count FROM jamf_change_requests WHERE serial = 'JAMF-INCOMPLETE-1'`).get().count === 0,
      'initial reviewed import does not create a false awaiting-sync change')

    jamf.runSyncFromDevices([
      ...resolvedDevices,
      { serial: 'JAMF-UNASSIGNED-1', model: 'MacBook Air' }
    ], { source: 'Smoke unassigned review', actor: db.getActor() })
    const unassignedNotification = db._db().prepare(`
      SELECT * FROM jamf_notifications
      WHERE serial = 'JAMF-UNASSIGNED-1' AND kind = 'jamf_only' AND status = 'Open'
    `).get()
    const unassignedResult = db.createJamfOnlyAsset(unassignedNotification.id, {
      type: 'MacBook', management_system: 'Jamf', make_model: 'Reviewed unassigned Mac',
      city: 'London', country: 'United Kingdom', assign_now: false
    })
    const unassignedAsset = db._db().prepare(`SELECT * FROM assets WHERE id = ?`).get(unassignedResult.id)
    assert(unassignedAsset.status === 'In stock' && !unassignedAsset.assignee,
      'reviewed Jamf-only Mac without a user can be added in stock')

    const superseded = asset('SUPERSEDED-1', 'Assigned', 'First User', 'first@example.com')
    db.returnAsset(superseded.id, { notes: 'Fixture handover', return_date: '2026-07-20' })
    const staleRemoval = db._db().prepare(`
      SELECT * FROM jamf_change_requests
      WHERE serial = 'SUPERSEDED-1' AND action = 'REMOVE' ORDER BY id DESC LIMIT 1
    `).get()
    db.assign(superseded.id, {
      notes: 'Fixture reassignment',
      assignee: 'Current User', assignee_email: 'current@example.com', assigned_date: '2026-07-21'
    })
    assert(db._db().prepare(`SELECT closed_at FROM jamf_change_requests WHERE id = ?`).get(staleRemoval.id).closed_at,
      'a newer assignment closes the older pending removal request')
    assert(db._db().prepare(`
      SELECT status FROM jamf_notifications WHERE change_request_id = ?
    `).get(staleRemoval.id).status === 'Archived',
    'a superseded removal notification disappears from the review queue')

    jamf.runSyncFromDevices([
      ...resolvedDevices,
      { serial: 'SUPERSEDED-1', userName: 'Current User', userEmail: 'current@example.com' }
    ], { source: 'Smoke superseded change', actor: db.getActor() })
    assert(!jamf.listNotifications({ status: 'All' }).rows.some((row) => row.serial === 'SUPERSEDED-1'),
      'a serial has no visible notifications after AssetFlow and Jamf assignments match')

    db._db().prepare(`
      UPDATE jamf_change_requests SET closed_at = NULL, closed_by = NULL, close_reason = NULL,
        verification_state = 'Action required' WHERE id = ?
    `).run(staleRemoval.id)
    db._db().prepare(`
      UPDATE jamf_notifications SET status = 'Open', current_state = 'Action required',
        closed_at = NULL, closed_by = NULL, close_reason = NULL WHERE change_request_id = ?
    `).run(staleRemoval.id)
    jamf.init(db._db())
    assert(db._db().prepare(`SELECT closed_at FROM jamf_change_requests WHERE id = ?`).get(staleRemoval.id).closed_at,
      'startup closes stale removal requests left by an older app version')
    assert(db._db().prepare(`
      SELECT status FROM jamf_notifications WHERE change_request_id = ?
    `).get(staleRemoval.id).status === 'Archived',
    'startup removes the stale In-stock notification from the visible queue')

    console.log('JAMF SMOKE OK - all assertions passed')
    app.exit(0)
  } catch (error) {
    console.error(error.stack || String(error))
    app.exit(1)
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_error) {}
  }
})
