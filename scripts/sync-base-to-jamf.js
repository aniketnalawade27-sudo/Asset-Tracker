'use strict'

const { app } = require('electron')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Database = require('better-sqlite3')
const { DB_FILE, resolveDataPath } = require('../electron/dataPath')

const ROOT = path.join(__dirname, '..')
const JAMF_DB = path.join(ROOT, '.dev-data', 'live-current', DB_FILE)
const BACKUP_DIR = path.join(ROOT, '.dev-data', 'backups')
const PROFILE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assetflow-base-merge-'))

app.setPath('userData', PROFILE_DIR)

function argument(name) {
  const exact = process.argv.indexOf(name)
  if (exact >= 0) return process.argv[exact + 1] || ''
  const prefixed = process.argv.find(value => value.startsWith(`${name}=`))
  return prefixed ? prefixed.slice(name.length + 1) : ''
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function tableCounts(database) {
  return Object.fromEntries([
    'jamf_sync_runs',
    'jamf_devices',
    'jamf_notifications',
    'jamf_change_requests'
  ].map(table => [table, database.prepare(`SELECT COUNT(*) count FROM ${table}`).get().count]))
}

function sameCounts(before, after) {
  return Object.keys(before).every(key => before[key] === after[key])
}

function cleanNull(value) {
  return value == null ? null : value
}

const ASSET_FIELDS = [
  'type',
  'make_model',
  'onboard_date',
  'status',
  'assignee',
  'assignee_email',
  'notes',
  'city',
  'country',
  'management_system',
  'updated_at'
]

function buildMerge(source, destination, since, apply) {
  const changedAssets = source.prepare(`
    SELECT DISTINCT a.*
    FROM audit_log log
    JOIN assets a ON a.id = log.asset_id
    WHERE log.at > ?
    ORDER BY a.id
  `).all(since)

  const destinationAsset = destination.prepare(`SELECT * FROM assets WHERE serial = ? COLLATE NOCASE`)
  const sourceHistory = source.prepare(`
    SELECT * FROM assignment_history WHERE asset_id = ? ORDER BY created_at, id
  `)
  const destinationHistory = destination.prepare(`
    SELECT * FROM assignment_history WHERE asset_id = ? AND created_at = ? ORDER BY id LIMIT 1
  `)
  const insertAsset = destination.prepare(`
    INSERT INTO assets (
      serial, type, make_model, onboard_date, status, assignee, assignee_email,
      notes, city, country, management_system, created_at, updated_at
    ) VALUES (
      @serial, @type, @make_model, @onboard_date, @status, @assignee, @assignee_email,
      @notes, @city, @country, @management_system, @created_at, @updated_at
    )
  `)
  const updateAsset = destination.prepare(`
    UPDATE assets SET
      type = @type,
      make_model = @make_model,
      onboard_date = @onboard_date,
      status = @status,
      assignee = @assignee,
      assignee_email = @assignee_email,
      notes = @notes,
      city = @city,
      country = @country,
      management_system = @management_system,
      updated_at = @updated_at
    WHERE id = @id
  `)
  const insertHistory = destination.prepare(`
    INSERT INTO assignment_history (
      asset_id, assignee, assignee_email, assigned_date, return_date, notes, created_at
    ) VALUES (
      @asset_id, @assignee, @assignee_email, @assigned_date, @return_date, @notes, @created_at
    )
  `)
  const updateHistory = destination.prepare(`
    UPDATE assignment_history SET
      assignee = @assignee,
      assignee_email = @assignee_email,
      assigned_date = @assigned_date,
      return_date = @return_date,
      notes = @notes
    WHERE id = @id
  `)
  const auditRows = source.prepare(`
    SELECT log.*, COALESCE(a.serial, log.serial) mapped_serial
    FROM audit_log log
    LEFT JOIN assets a ON a.id = log.asset_id
    WHERE log.at > ?
    ORDER BY log.at, log.id
  `).all(since)
  const auditExists = destination.prepare(`
    SELECT 1 FROM audit_log
    WHERE asset_id IS @asset_id
      AND serial IS @serial
      AND actor IS @actor
      AND action IS @action
      AND field IS @field
      AND old_value IS @old_value
      AND new_value IS @new_value
      AND at IS @at
    LIMIT 1
  `)
  const insertAudit = destination.prepare(`
    INSERT INTO audit_log (asset_id, serial, actor, action, field, old_value, new_value, at)
    VALUES (@asset_id, @serial, @actor, @action, @field, @old_value, @new_value, @at)
  `)

  const summary = {
    changedAssets: changedAssets.length,
    assetsToCreate: 0,
    assetsToUpdate: 0,
    historyRowsToCreate: 0,
    historyRowsToUpdate: 0,
    auditRowsToCreate: 0
  }

  const merge = destination.transaction(() => {
    const destinationIds = new Map()

    for (const sourceAsset of changedAssets) {
      let current = destinationAsset.get(sourceAsset.serial)
      if (!current) {
        summary.assetsToCreate++
        if (apply) {
          const result = insertAsset.run(sourceAsset)
          current = { id: result.lastInsertRowid }
        }
      } else {
        const changed = ASSET_FIELDS.some(field => cleanNull(current[field]) !== cleanNull(sourceAsset[field]))
        if (changed) {
          summary.assetsToUpdate++
          if (apply) updateAsset.run({ ...sourceAsset, id: current.id })
        }
      }

      const destinationId = current?.id
      if (destinationId != null) destinationIds.set(sourceAsset.serial.toLocaleLowerCase(), destinationId)

      for (const history of sourceHistory.all(sourceAsset.id)) {
        const existing = destinationId == null ? null : destinationHistory.get(destinationId, history.created_at)
        if (!existing) {
          summary.historyRowsToCreate++
          if (apply) insertHistory.run({ ...history, asset_id: destinationId })
          continue
        }

        const changed = ['assignee', 'assignee_email', 'assigned_date', 'return_date', 'notes']
          .some(field => cleanNull(existing[field]) !== cleanNull(history[field]))
        if (changed) {
          summary.historyRowsToUpdate++
          if (apply) updateHistory.run({ ...history, id: existing.id })
        }
      }
    }

    for (const row of auditRows) {
      const serial = cleanNull(row.mapped_serial)
      const assetId = serial == null
        ? null
        : (destinationIds.get(String(serial).toLocaleLowerCase()) || destinationAsset.get(serial)?.id || null)
      const values = {
        asset_id: assetId,
        serial,
        actor: row.actor,
        action: row.action,
        field: cleanNull(row.field),
        old_value: cleanNull(row.old_value),
        new_value: cleanNull(row.new_value),
        at: row.at
      }
      if (!auditExists.get(values)) {
        summary.auditRowsToCreate++
        if (apply) insertAudit.run(values)
      }
    }
  })

  merge()
  return summary
}

app.whenReady().then(async () => {
  const apply = process.argv.includes('--apply')
  const since = argument('--since')
  let source
  let destination
  let snapshot

  try {
    if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(since)) {
      throw new Error('Provide the separation time with --since "YYYY-MM-DD HH:MM:SS".')
    }

    const baseDb = process.env.ASSETFLOW_BASE_DB || path.join(resolveDataPath(app.getPath('appData')), DB_FILE)
    if (!fs.existsSync(baseDb)) throw new Error('The original AssetFlow database was not found.')
    if (!fs.existsSync(JAMF_DB)) throw new Error('The protected Jamf database was not found.')

    source = new Database(baseDb, { readonly: true, fileMustExist: true })
    destination = new Database(JAMF_DB, { readonly: !apply, fileMustExist: true })
    if (apply) {
      destination.pragma('foreign_keys = ON')
      fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 })
      fs.chmodSync(BACKUP_DIR, 0o700)
      const stamp = timestamp()
      const baseBackup = path.join(BACKUP_DIR, `base-before-merge-${stamp}.db`)
      const jamfBackup = path.join(BACKUP_DIR, `jamf-before-merge-${stamp}.db`)
      await source.backup(baseBackup)
      await destination.backup(jamfBackup)
      fs.chmodSync(baseBackup, 0o600)
      fs.chmodSync(jamfBackup, 0o600)
      source.close()
      source = new Database(baseBackup, { readonly: true, fileMustExist: true })
      snapshot = { baseBackup, jamfBackup }
    }

    const jamfBefore = tableCounts(destination)
    const summary = buildMerge(source, destination, since, apply)
    const jamfAfter = tableCounts(destination)
    const foreignKeyProblems = apply ? destination.pragma('foreign_key_check').length : 0
    const integrity = apply ? destination.pragma('integrity_check')[0]?.integrity_check : 'not run in preview'

    if (!sameCounts(jamfBefore, jamfAfter)) {
      throw new Error('Jamf integration tables changed unexpectedly; restore the Jamf backup.')
    }
    if (foreignKeyProblems) throw new Error('Foreign-key verification failed; restore the Jamf backup.')
    if (apply && integrity !== 'ok') throw new Error('Database integrity verification failed; restore the Jamf backup.')

    console.log(JSON.stringify({
      mode: apply ? 'applied' : 'preview',
      since,
      ...summary,
      jamfIntegrationTablesPreserved: true,
      foreignKeyProblems,
      integrity,
      backups: snapshot
    }, null, 2))
    app.exit(0)
  } catch (error) {
    console.error(error.message || String(error))
    app.exit(1)
  } finally {
    try { source?.close() } catch (_error) {}
    try { destination?.close() } catch (_error) {}
    try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }) } catch (_error) {}
  }
})
