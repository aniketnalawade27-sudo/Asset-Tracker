'use strict'

const jamfClient = require('./jamfClient')

let db = null

const GENERAL_KINDS = [
  'jamf_only',
  'missing_from_jamf',
  'assignment_mismatch',
  'jamf_assignment_for_stock',
  'management_source_mismatch'
]

function now() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}

function clean(value) {
  const text = String(value == null ? '' : value).trim()
  return text || null
}

function key(value) {
  return String(value == null ? '' : value).trim().toLocaleLowerCase()
}

function sameIdentity(appName, appEmail, jamfName, jamfEmail) {
  return key(appName) === key(jamfName) && key(appEmail) === key(jamfEmail)
}

function normalizeDevice(input) {
  const serial = clean(input.serial || input.serialNumber)
  if (!serial) throw new Error('Every Jamf device must have a serial number.')
  return {
    serial,
    jamf_id: clean(input.jamf_id || input.jamfId || input.id),
    user_name: clean(input.user_name || input.userName || input.realname),
    user_email: clean(input.user_email || input.userEmail || input.email),
    model: clean(input.model || input.make_model),
    city: clean(input.city),
    country: clean(input.country)
  }
}

function init(handle) {
  db = handle
  db.exec(`
    CREATE TABLE IF NOT EXISTS jamf_sync_runs (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      source             TEXT NOT NULL,
      started_by         TEXT NOT NULL,
      started_at         TEXT NOT NULL,
      completed_at       TEXT,
      status             TEXT NOT NULL,
      device_count       INTEGER NOT NULL DEFAULT 0,
      open_notifications INTEGER NOT NULL DEFAULT 0,
      error              TEXT
    );

    CREATE TABLE IF NOT EXISTS jamf_devices (
      serial        TEXT PRIMARY KEY COLLATE NOCASE,
      jamf_id       TEXT,
      user_name     TEXT,
      user_email    TEXT,
      model         TEXT,
      city          TEXT,
      country       TEXT,
      sync_run_id   INTEGER REFERENCES jamf_sync_runs(id),
      last_seen_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jamf_change_requests (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id             INTEGER REFERENCES assets(id) ON DELETE SET NULL,
      serial               TEXT NOT NULL COLLATE NOCASE,
      action               TEXT NOT NULL,
      previous_user_name   TEXT,
      previous_user_email  TEXT,
      app_user_name        TEXT,
      app_user_email       TEXT,
      reason               TEXT,
      changed_by           TEXT NOT NULL,
      changed_at           TEXT NOT NULL,
      verification_state   TEXT NOT NULL DEFAULT 'Awaiting sync',
      verification_message TEXT,
      first_checked_run_id INTEGER REFERENCES jamf_sync_runs(id),
      last_checked_run_id  INTEGER REFERENCES jamf_sync_runs(id),
      last_checked_at      TEXT,
      jamf_present         INTEGER,
      jamf_user_name       TEXT,
      jamf_user_email      TEXT,
      closed_at            TEXT,
      closed_by            TEXT,
      close_reason         TEXT
    );

    CREATE TABLE IF NOT EXISTS jamf_notifications (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      kind               TEXT NOT NULL,
      serial             TEXT NOT NULL COLLATE NOCASE,
      asset_id           INTEGER REFERENCES assets(id) ON DELETE SET NULL,
      change_request_id  INTEGER REFERENCES jamf_change_requests(id) ON DELETE CASCADE,
      severity           TEXT NOT NULL,
      title              TEXT NOT NULL,
      detail             TEXT,
      status             TEXT NOT NULL DEFAULT 'Open',
      current_state      TEXT NOT NULL,
      app_status         TEXT,
      app_user_name      TEXT,
      app_user_email     TEXT,
      jamf_present       INTEGER,
      jamf_user_name     TEXT,
      jamf_user_email    TEXT,
      city               TEXT,
      country            TEXT,
      first_seen_at      TEXT NOT NULL,
      last_checked_at    TEXT NOT NULL,
      last_sync_run_id   INTEGER REFERENCES jamf_sync_runs(id),
      closed_at          TEXT,
      closed_by          TEXT,
      close_reason       TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_jamf_notifications_status
      ON jamf_notifications(status, current_state);
    CREATE INDEX IF NOT EXISTS idx_jamf_notifications_location
      ON jamf_notifications(country, city);
    CREATE INDEX IF NOT EXISTS idx_jamf_notifications_serial
      ON jamf_notifications(serial);
    CREATE INDEX IF NOT EXISTS idx_jamf_changes_state
      ON jamf_change_requests(verification_state, closed_at);
  `)
  db.transaction(() => {
    const startedAt = now()
    archiveResolvedNotifications(startedAt)
    archiveSupersededChangeRequests(startedAt)
  })()
}

function ensureReady() {
  if (!db) throw new Error('Jamf workflow is not initialized.')
}

function archiveResolvedNotifications(resolvedAt) {
  const reason = 'Issue was resolved by the latest Jamf sync.'
  const notifications = db.prepare(`
    SELECT * FROM jamf_notifications
    WHERE status = 'Open' AND current_state = 'Ready to close'
  `).all()
  const archiveNotification = db.prepare(`
    UPDATE jamf_notifications SET
      status = 'Archived',
      closed_at = COALESCE(closed_at, ?),
      closed_by = COALESCE(closed_by, 'Jamf sync'),
      close_reason = COALESCE(close_reason, ?)
    WHERE id = ?
  `)
  const closeChangeRequest = db.prepare(`
    UPDATE jamf_change_requests SET
      closed_at = COALESCE(closed_at, ?),
      closed_by = COALESCE(closed_by, 'Jamf sync'),
      close_reason = COALESCE(close_reason, ?)
    WHERE id = ?
  `)
  const auditArchive = db.prepare(`
    INSERT INTO audit_log (asset_id, serial, actor, action, field, old_value, new_value, at)
    VALUES (?, ?, 'Jamf sync', 'archived Jamf notification', 'reason', NULL, ?, ?)
  `)
  for (const notification of notifications) {
    archiveNotification.run(resolvedAt, reason, notification.id)
    if (notification.change_request_id) {
      closeChangeRequest.run(resolvedAt, reason, notification.change_request_id)
    }
    auditArchive.run(notification.asset_id || null, notification.serial, reason, resolvedAt)
  }
  return notifications.length
}

function archiveChanges(changes, archivedAt, archivedBy, reason) {
  if (!changes.length) return 0
  const closeChange = db.prepare(`
    UPDATE jamf_change_requests SET
      verification_state = 'Superseded', verification_message = ?,
      closed_at = ?, closed_by = ?, close_reason = ?
    WHERE id = ? AND closed_at IS NULL
  `)
  const openNotifications = db.prepare(`
    SELECT * FROM jamf_notifications
    WHERE change_request_id = ? AND status = 'Open'
  `)
  const archiveNotification = db.prepare(`
    UPDATE jamf_notifications SET
      status = 'Archived', closed_at = ?, closed_by = ?, close_reason = ?
    WHERE id = ?
  `)
  const auditArchive = db.prepare(`
    INSERT INTO audit_log (asset_id, serial, actor, action, field, old_value, new_value, at)
    VALUES (?, ?, ?, 'archived Jamf notification', 'reason', NULL, ?, ?)
  `)
  let archived = 0
  for (const change of changes) {
    if (!closeChange.run(reason, archivedAt, archivedBy, reason, change.id).changes) continue
    for (const notification of openNotifications.all(change.id)) {
      archiveNotification.run(archivedAt, archivedBy, reason, notification.id)
      auditArchive.run(
        notification.asset_id || change.asset_id || null,
        notification.serial || change.serial,
        archivedBy,
        reason,
        archivedAt
      )
    }
    archived += 1
  }
  return archived
}

function archiveOpenChangesForSerial(serial, archivedAt, archivedBy) {
  const changes = db.prepare(`
    SELECT * FROM jamf_change_requests
    WHERE serial = ? COLLATE NOCASE AND closed_at IS NULL
    ORDER BY id
  `).all(serial)
  return archiveChanges(
    changes,
    archivedAt,
    archivedBy,
    'Superseded by a newer AssetFlow assignment change.'
  )
}

function archiveSupersededChangeRequests(archivedAt) {
  const candidates = db.prepare(`
    SELECT c.*, a.status current_app_status,
      a.assignee current_app_user_name, a.assignee_email current_app_user_email
    FROM jamf_change_requests c
    JOIN assets a ON a.id = c.asset_id
    WHERE c.closed_at IS NULL
    ORDER BY c.id
  `).all()
  const changes = candidates.filter((change) => {
    if (change.action === 'REMOVE') return change.current_app_status === 'Assigned'
    return change.current_app_status !== 'Assigned' || !sameIdentity(
      change.app_user_name,
      change.app_user_email,
      change.current_app_user_name,
      change.current_app_user_email
    )
  })
  return archiveChanges(
    changes,
    archivedAt,
    'AssetFlow',
    'The pending Jamf check no longer matches the current AssetFlow assignment.'
  )
}

function recordAssetChange({
  assetId, serial, action, previousUserName, previousUserEmail,
  appUserName, appUserEmail, reason, actor, appStatus, city, country
}) {
  ensureReady()
  const ts = now()
  const normalizedAction = action === 'REMOVE' ? 'REMOVE' : 'ASSIGN'
  const changedBy = clean(actor) || 'admin'
  archiveOpenChangesForSerial(serial, ts, changedBy)
  const info = db.prepare(`
    INSERT INTO jamf_change_requests (
      asset_id, serial, action, previous_user_name, previous_user_email,
      app_user_name, app_user_email, reason, changed_by, changed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    assetId || null, serial, normalizedAction,
    clean(previousUserName), clean(previousUserEmail), clean(appUserName), clean(appUserEmail),
    clean(reason) || (normalizedAction === 'REMOVE' ? 'Device returned to stock' : 'Device assigned'),
    changedBy, ts
  )

  const title = normalizedAction === 'REMOVE'
    ? 'Waiting for Jamf removal check'
    : 'Waiting for Jamf assignment check'
  db.prepare(`
    INSERT INTO jamf_notifications (
      kind, serial, asset_id, change_request_id, severity, title, detail,
      current_state, app_status, app_user_name, app_user_email,
      jamf_present, city, country, first_seen_at, last_checked_at
    ) VALUES ('change_verification', ?, ?, ?, 'medium', ?, ?,
              'Awaiting sync', ?, ?, ?, NULL, ?, ?, ?, ?)
  `).run(
    serial, assetId || null, info.lastInsertRowid, title,
    normalizedAction === 'REMOVE'
      ? 'AssetFlow records this Mac as In Stock.'
      : 'AssetFlow has recorded a new user assignment.',
    clean(appStatus), clean(appUserName), clean(appUserEmail),
    clean(city), clean(country), ts, ts
  )
  return info.lastInsertRowid
}

function updateChangeNotification(change, device, state, runId, checkedAt) {
  const present = device ? 1 : 0
  let severity = 'medium'
  let title
  let detail
  let currentState

  if (change.action === 'REMOVE') {
    if (!device) {
      title = 'Removal detected in Jamf'
      detail = 'The Mac is absent from the latest Jamf inventory.'
      currentState = 'Ready to close'
    } else {
      severity = 'high'
      title = 'Remove Mac from Jamf'
      detail = 'AssetFlow shows this Mac as In Stock, but it remains in Jamf.'
      currentState = 'Action required'
    }
  } else if (state === 'Confirmed') {
    title = 'Assignment matches Jamf'
    detail = 'User name and email match the latest Jamf inventory.'
    currentState = 'Ready to close'
  } else if (!device) {
    severity = 'high'
    title = 'Assigned Mac missing from Jamf'
    detail = 'The Mac did not appear in the latest Jamf inventory after assignment.'
    currentState = 'Action required'
  } else {
    severity = 'high'
    title = 'Jamf assignment needs review'
    detail = 'The assigned user name or email differs between AssetFlow and Jamf.'
    currentState = 'Action required'
  }

  db.prepare(`
    UPDATE jamf_notifications SET
      severity = ?, title = ?, detail = ?, current_state = ?,
      jamf_present = ?, jamf_user_name = ?, jamf_user_email = ?,
      last_checked_at = ?, last_sync_run_id = ?
    WHERE change_request_id = ? AND status = 'Open'
  `).run(
    severity, title, detail, currentState, present,
    device?.user_name || null, device?.user_email || null,
    checkedAt, runId, change.id
  )
}

function upsertGeneralNotification(kind, asset, device, runId, checkedAt) {
  const definitions = {
    jamf_only: {
      severity: 'medium',
      state: 'Review required',
      title: 'Mac exists in Jamf only',
      detail: 'Review this Mac and add it to AssetFlow if it belongs in inventory.'
    },
    missing_from_jamf: {
      severity: 'high',
      state: 'Action required',
      title: 'Assigned Mac missing from Jamf',
      detail: 'AssetFlow shows an assignment, but the serial is absent from Jamf.'
    },
    assignment_mismatch: {
      severity: 'high',
      state: 'Action required',
      title: 'Assigned user does not match',
      detail: 'User name or email differs between AssetFlow and Jamf.'
    },
    jamf_assignment_for_stock: {
      severity: 'high',
      state: 'Action required',
      title: 'Jamf assignment conflicts with In Stock',
      detail: 'Jamf contains this Mac while AssetFlow records it as In Stock.'
    },
    management_source_mismatch: {
      severity: 'high',
      state: 'Action required',
      title: 'Management system does not match Jamf',
      detail: 'This serial exists in Jamf, but AssetFlow is not configured to manage it with Jamf.'
    }
  }
  const definition = definitions[kind]
  const serial = asset?.serial || device?.serial
  const city = clean(asset?.city) || clean(device?.city)
  const country = clean(asset?.country) || clean(device?.country)
  const existing = db.prepare(`
    SELECT id FROM jamf_notifications
    WHERE kind = ? AND serial = ? COLLATE NOCASE AND status = 'Open'
      AND change_request_id IS NULL
    ORDER BY id DESC LIMIT 1
  `).get(kind, serial)

  if (existing) {
    db.prepare(`
      UPDATE jamf_notifications SET
        severity = ?, title = ?, detail = ?, current_state = ?,
        asset_id = ?, app_status = ?, app_user_name = ?, app_user_email = ?,
        jamf_present = ?, jamf_user_name = ?, jamf_user_email = ?,
        city = ?, country = ?, last_checked_at = ?, last_sync_run_id = ?
      WHERE id = ?
    `).run(
      definition.severity, definition.title, definition.detail, definition.state,
      asset?.id || null, asset?.status || null, asset?.assignee || null, asset?.assignee_email || null,
      device ? 1 : 0, device?.user_name || null, device?.user_email || null,
      city, country, checkedAt, runId, existing.id
    )
    return existing.id
  }

  const notificationId = db.prepare(`
    INSERT INTO jamf_notifications (
      kind, serial, asset_id, severity, title, detail, current_state,
      app_status, app_user_name, app_user_email,
      jamf_present, jamf_user_name, jamf_user_email,
      city, country, first_seen_at, last_checked_at, last_sync_run_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    kind, serial, asset?.id || null, definition.severity, definition.title, definition.detail, definition.state,
    asset?.status || null, asset?.assignee || null, asset?.assignee_email || null,
    device ? 1 : 0, device?.user_name || null, device?.user_email || null,
    city, country, checkedAt, checkedAt, runId
  ).lastInsertRowid
  db.prepare(`INSERT INTO audit_log(asset_id,serial,actor,action,field,new_value,at)
    VALUES (?,?,'Jamf sync','opened Jamf notification','reason',?,?)`).run(asset?.id || null, serial, definition.detail, checkedAt)
  return notificationId
}

function runSyncFromDevices(rawDevices, { source = 'Manual', actor = 'admin' } = {}) {
  ensureReady()
  const startedAt = now()
  const bySerial = new Map()
  for (const raw of rawDevices || []) {
    const device = normalizeDevice(raw)
    bySerial.set(key(device.serial), device)
  }
  const devices = [...bySerial.values()]
  const run = db.prepare(`
    INSERT INTO jamf_sync_runs (source, started_by, started_at, status)
    VALUES (?, ?, ?, 'Running')
  `).run(clean(source) || 'Manual', clean(actor) || 'admin', startedAt)
  const runId = run.lastInsertRowid

  try {
    const sync = db.transaction(() => {
      db.prepare(`DELETE FROM jamf_devices`).run()
      const insertDevice = db.prepare(`
        INSERT INTO jamf_devices (
          serial, jamf_id, user_name, user_email, model, city, country, sync_run_id, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const device of devices) {
        insertDevice.run(
          device.serial, device.jamf_id, device.user_name, device.user_email,
          device.model, device.city, device.country, runId, startedAt
        )
      }

      archiveSupersededChangeRequests(startedAt)

      db.prepare(`
        UPDATE jamf_notifications
        SET current_state = 'Not detected in latest sync',
            last_checked_at = ?, last_sync_run_id = ?
        WHERE status = 'Open' AND change_request_id IS NULL
      `).run(startedAt, runId)

      const openChanges = db.prepare(`
        SELECT * FROM jamf_change_requests
        WHERE closed_at IS NULL AND changed_at <= ?
        ORDER BY id
      `).all(startedAt)
      const changeSerials = new Set(openChanges.map((change) => key(change.serial)))

      for (const change of openChanges) {
        const device = bySerial.get(key(change.serial)) || null
        const confirmed = change.action === 'REMOVE'
          ? !device
          : Boolean(device && sameIdentity(
            change.app_user_name, change.app_user_email,
            device.user_name, device.user_email
          ))
        const state = confirmed ? 'Confirmed' : 'Action required'
        const message = confirmed
          ? (change.action === 'REMOVE' ? 'Removal detected in Jamf.' : 'Assignment matches Jamf.')
          : (device ? 'Jamf and AssetFlow user details differ.' : 'Serial is missing from Jamf.')
        db.prepare(`
          UPDATE jamf_change_requests SET
            verification_state = ?, verification_message = ?,
            first_checked_run_id = COALESCE(first_checked_run_id, ?),
            last_checked_run_id = ?, last_checked_at = ?,
            jamf_present = ?, jamf_user_name = ?, jamf_user_email = ?
          WHERE id = ?
        `).run(
          state, message, runId, runId, startedAt, device ? 1 : 0,
          device?.user_name || null, device?.user_email || null, change.id
        )
        updateChangeNotification(change, device, state, runId, startedAt)
      }

      const assets = db.prepare(`SELECT * FROM assets`).all()
      const assetsBySerial = new Map(assets.map((asset) => [key(asset.serial), asset]))

      for (const device of devices) {
        const serialKey = key(device.serial)
        const asset = assetsBySerial.get(serialKey)
        if (!asset) {
          upsertGeneralNotification('jamf_only', null, device, runId, startedAt)
          continue
        }
        if (changeSerials.has(serialKey)) continue
        if (asset.management_system !== 'Jamf') {
          upsertGeneralNotification('management_source_mismatch', asset, device, runId, startedAt)
        } else if (asset.status === 'In stock') {
          upsertGeneralNotification('jamf_assignment_for_stock', asset, device, runId, startedAt)
        } else if (asset.status === 'Assigned' && !sameIdentity(
          asset.assignee, asset.assignee_email, device.user_name, device.user_email
        )) {
          upsertGeneralNotification('assignment_mismatch', asset, device, runId, startedAt)
        }
      }

      for (const asset of assets) {
        const serialKey = key(asset.serial)
        if (changeSerials.has(serialKey)) continue
        if (asset.management_system === 'Jamf' && asset.status === 'Assigned' && !bySerial.has(serialKey)) {
          upsertGeneralNotification('missing_from_jamf', asset, null, runId, startedAt)
        }
      }

      const archiveReason = 'Issue was not detected in the latest Jamf sync.'
      const staleNotifications = db.prepare(`
        SELECT * FROM jamf_notifications
        WHERE change_request_id IS NULL
          AND current_state = 'Not detected in latest sync'
          AND status <> 'Archived'
      `).all()
      const archiveNotification = db.prepare(`
        UPDATE jamf_notifications SET
          status = 'Archived',
          closed_at = COALESCE(closed_at, ?),
          closed_by = COALESCE(closed_by, 'Jamf sync'),
          close_reason = COALESCE(close_reason, ?)
        WHERE id = ?
      `)
      const auditArchive = db.prepare(`
        INSERT INTO audit_log (asset_id, serial, actor, action, field, old_value, new_value, at)
        VALUES (?, ?, 'Jamf sync', 'archived Jamf notification', 'reason', NULL, ?, ?)
      `)
      for (const notification of staleNotifications) {
        archiveNotification.run(startedAt, archiveReason, notification.id)
        auditArchive.run(notification.asset_id || null, notification.serial, archiveReason, startedAt)
      }

      archiveResolvedNotifications(startedAt)

      db.prepare(`INSERT INTO audit_log(actor,action,field,new_value,at) VALUES (?,'Jamf sync','reason',?,?)`)
        .run(actor, 'Refreshed Mac inventory to compare Jamf and AssetFlow assignments.', startedAt)
      const openCount = db.prepare(
        `SELECT COUNT(*) count FROM jamf_notifications WHERE status = 'Open'`
      ).get().count
      db.prepare(`
        UPDATE jamf_sync_runs SET
          status = 'Complete', completed_at = ?, device_count = ?, open_notifications = ?
        WHERE id = ?
      `).run(now(), devices.length, openCount, runId)
    })
    sync()
  } catch (error) {
    db.prepare(`
      UPDATE jamf_sync_runs SET status = 'Failed', completed_at = ?, error = ? WHERE id = ?
    `).run(now(), String(error.message || error), runId)
    throw error
  }

  return getOverview()
}

let configuredSync
function runConfiguredSync(actor) {
  if (!configuredSync) {
    configuredSync = require('./dailySchedule').trackAttempt(db, 'Jamf', async () => {
      const result = await jamfClient.fetchInventory()
      runSyncFromDevices(result.devices, { source: result.source || 'Manual', actor })
    }).then(getOverview)
      .finally(() => { configuredSync = null })
  }
  return configuredSync
}

function getOverview() {
  ensureReady()
  const config = jamfClient.configuration()
  const lastSync = db.prepare(`
    SELECT * FROM jamf_sync_runs WHERE status = 'Complete' ORDER BY id DESC LIMIT 1
  `).get() || null
  const counts = db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'Open' THEN 1 ELSE 0 END) open_count,
      SUM(CASE WHEN status = 'Open' AND current_state = 'Action required' THEN 1 ELSE 0 END) action_count,
      SUM(CASE WHEN status = 'Open' AND current_state = 'Awaiting sync' THEN 1 ELSE 0 END) awaiting_count,
      SUM(CASE WHEN status = 'Open' AND current_state = 'Ready to close' THEN 1 ELSE 0 END) ready_count
    FROM jamf_notifications
  `).get()
  const deviceCount = db.prepare(`SELECT COUNT(*) count FROM jamf_devices`).get().count
  return {
    connection: {
      mode: config.mode,
      ready: config.ready,
      label: config.label,
      missing: config.missing || []
    },
    schedule: require('./dailySchedule').scheduleLabel(),
    health: require('./dailySchedule').syncHealth(db, 'Jamf', lastSync?.completed_at),
    lastSync,
    deviceCount,
    openCount: counts.open_count || 0,
    actionCount: counts.action_count || 0,
    awaitingCount: counts.awaiting_count || 0,
    readyCount: counts.ready_count || 0
  }
}

function listNotifications({
  search = '', status = 'Open', kind = '', country = '', city = '', state = '', limit = 500
} = {}) {
  ensureReady()
  const where = [`n.status <> 'Archived'`]
  const params = { limit }
  if (status && status !== 'All') { where.push('n.status = @status'); params.status = status }
  if (kind) { where.push('n.kind = @kind'); params.kind = kind }
  if (country) { where.push('n.country = @country'); params.country = country }
  if (city) { where.push('n.city = @city'); params.city = city }
  if (state) { where.push('n.current_state = @state'); params.state = state }
  if (search) {
    where.push(`(
      n.serial LIKE @search OR n.title LIKE @search OR
      n.app_user_name LIKE @search OR n.app_user_email LIKE @search OR
      n.jamf_user_name LIKE @search OR n.jamf_user_email LIKE @search
    )`)
    params.search = `%${search}%`
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const rows = db.prepare(`
    SELECT n.*, a.type, COALESCE(a.make_model, j.model) make_model
    FROM jamf_notifications n
    LEFT JOIN assets a ON a.id = n.asset_id
    LEFT JOIN jamf_devices j ON j.serial = n.serial COLLATE NOCASE
    ${clause}
    ORDER BY
      MIN(CASE n.current_state WHEN 'Action required' THEN 0 WHEN 'Awaiting sync' THEN 1 ELSE 2 END)
        OVER (PARTITION BY n.serial COLLATE NOCASE),
      MAX(n.last_checked_at) OVER (PARTITION BY n.serial COLLATE NOCASE) DESC,
      n.serial COLLATE NOCASE,
      CASE n.current_state WHEN 'Action required' THEN 0 WHEN 'Awaiting sync' THEN 1
                           WHEN 'Ready to close' THEN 2 ELSE 3 END,
      n.last_checked_at DESC, n.id DESC
    LIMIT @limit
  `).all(params)
  const facets = {
    countries: db.prepare(`
      SELECT DISTINCT country value FROM jamf_notifications
      WHERE status = 'Open' AND country IS NOT NULL AND country <> '' ORDER BY country COLLATE NOCASE
    `).all().map((row) => row.value),
    cities: db.prepare(`
      SELECT DISTINCT city value FROM jamf_notifications
      WHERE status = 'Open' AND city IS NOT NULL AND city <> '' ORDER BY city COLLATE NOCASE
    `).all().map((row) => row.value)
  }
  return { rows, total: rows.length, facets }
}

function getNotification(id) {
  ensureReady()
  const notification = db.prepare(`
    SELECT n.*, a.type, COALESCE(a.make_model, j.model) make_model
    FROM jamf_notifications n
    LEFT JOIN assets a ON a.id = n.asset_id
    LEFT JOIN jamf_devices j ON j.serial = n.serial COLLATE NOCASE
    WHERE n.id = ?
  `).get(id)
  if (!notification) return null
  const change = notification.change_request_id
    ? db.prepare(`SELECT * FROM jamf_change_requests WHERE id = ?`).get(notification.change_request_id)
    : null
  return { notification, change }
}

function closeNotification(id, reason, actor) {
  ensureReady()
  const cleanReason = clean(reason)
  if (!cleanReason) throw new Error('Please enter a reason for closing this notification.')
  const notification = db.prepare(`SELECT * FROM jamf_notifications WHERE id = ?`).get(id)
  if (!notification) throw new Error('Notification not found.')
  if (notification.status !== 'Open') throw new Error('Notification is already closed.')
  const ts = now()
  const closedBy = clean(actor) || 'admin'
  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE jamf_notifications SET
        status = 'Closed', closed_at = ?, closed_by = ?, close_reason = ?
      WHERE id = ?
    `).run(ts, closedBy, cleanReason, id)
    if (notification.change_request_id) {
      db.prepare(`
        UPDATE jamf_change_requests SET closed_at = ?, closed_by = ?, close_reason = ? WHERE id = ?
      `).run(ts, closedBy, cleanReason, notification.change_request_id)
    }
    db.prepare(`
      INSERT INTO audit_log (asset_id, serial, actor, action, field, old_value, new_value, at)
      VALUES (?, ?, ?, 'closed Jamf notification', 'reason', NULL, ?, ?)
    `).run(notification.asset_id || null, notification.serial, closedBy, cleanReason, ts)
  })
  tx()
  return { ok: true }
}

function managerAction(change) {
  if (change.action === 'REMOVE') {
    return 'Clear the assigned user and remove this Mac from Jamf.'
  }
  if (!change.jamf_present) {
    return 'Investigate why this assigned Mac has not appeared in Jamf.'
  }
  return 'Review and correct the assigned user details in Jamf.'
}

function getManagerSummary() {
  ensureReady()
  const latestSync = db.prepare(`
    SELECT * FROM jamf_sync_runs WHERE status = 'Complete' ORDER BY id DESC LIMIT 1
  `).get() || null
  const changes = db.prepare(`
    SELECT c.*, a.city, a.country, a.make_model
    FROM jamf_change_requests c
    LEFT JOIN assets a ON a.id = c.asset_id
    WHERE c.closed_at IS NULL
      AND c.verification_state = 'Action required'
      AND c.first_checked_run_id IS NOT NULL
    ORDER BY c.changed_at
  `).all()
  return {
    latestSync,
    delivery: 'Not configured',
    rows: changes.map((change) => ({ ...change, required_action: managerAction(change) }))
  }
}

module.exports = {
  GENERAL_KINDS,
  init,
  recordAssetChange,
  runSyncFromDevices,
  runConfiguredSync,
  getOverview,
  listNotifications,
  getNotification,
  closeNotification,
  getManagerSummary
}
