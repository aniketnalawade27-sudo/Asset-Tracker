'use strict'

const XLSX = require('xlsx')
const db = require('./db')

// Column order used for both the import template and the register export.
const TEMPLATE_COLUMNS = ['serial', 'type', 'management_system', 'make_model', 'city', 'country', 'onboard_date', 'notes']
const TEMPLATE_HEADERS = {
  serial: 'Serial number',
  type: `Type (${db.TYPES.join('/')})`,
  management_system: 'Management system (Jamf/Intune/None)',
  make_model: 'Make / model',
  city: 'City',
  country: 'Country',
  onboard_date: 'Onboard date (YYYY-MM-DD)',
  notes: 'Notes'
}

function autoWidth(rows, headers) {
  const keys = Object.keys(headers)
  return keys.map(k => {
    let w = String(headers[k]).length
    for (const r of rows) w = Math.max(w, String(r[k] == null ? '' : r[k]).length)
    return { wch: Math.min(Math.max(w + 2, 10), 50) }
  })
}

function formatDateCell(value) {
  if (value == null || value === '') return ''
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10)
  const s = String(value).trim()
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10)
  return s
}

function cellText(value) {
  if (value == null) return ''
  if (value instanceof Date) return formatDateCell(value)
  return String(value).trim()
}

function sameText(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()
}

function normalizeTypeValue(value, fallback) {
  const raw = String(value || '').trim()
  if (!raw) return fallback
  return db.TYPES.find(t => t.toLowerCase() === raw.toLowerCase()) || raw
}

function normalizeManagementValue(value, fallback = 'None') {
  const raw = String(value || '').trim()
  if (!raw) return fallback
  return db.MANAGEMENT_SYSTEMS.find(system => system.toLowerCase() === raw.toLowerCase()) || raw
}

// --- Template ---------------------------------------------------------------
function buildTemplateWorkbook() {
  const example = {
    serial: '5CG1234XYZ',
    type: 'Windows Laptop',
    management_system: 'Intune',
    make_model: 'Dell Latitude 7420',
    city: 'London',
    country: 'United Kingdom',
    onboard_date: '2024-03-15',
    notes: 'Optional notes'
  }
  const ws = XLSX.utils.json_to_sheet([example], { header: TEMPLATE_COLUMNS })
  // Replace machine keys with friendly headers.
  XLSX.utils.sheet_add_aoa(ws, [TEMPLATE_COLUMNS.map(c => TEMPLATE_HEADERS[c])], { origin: 'A1' })
  ws['!cols'] = autoWidth([example], TEMPLATE_HEADERS)
  ws['!freeze'] = { xSplit: 0, ySplit: 1 }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Assets')
  return wb
}

function writeTemplate(filePath) {
  XLSX.writeFile(buildTemplateWorkbook(), filePath)
}

// --- Import -----------------------------------------------------------------
// Reads the file, maps headers (friendly OR machine), returns a preview with
// per-row validation. Nothing is written until confirmImport() is called.
function normalizeHeader(h) {
  const s = String(h || '').toLowerCase().trim()
  if (s.startsWith('serial')) return 'serial'
  if (s.startsWith('type')) return 'type'
  if (s.includes('management') || s.includes('mdm')) return 'management_system'
  if (s.startsWith('make') || s.includes('model')) return 'make_model'
  if (s.startsWith('city')) return 'city'
  if (s.startsWith('country')) return 'country'
  if (s.startsWith('onboard') || s.includes('date')) return 'onboard_date'
  if (s.startsWith('note')) return 'notes'
  return null
}

function sheetRows(ws) {
  const first = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r + 1 : 1
  return XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: true })
    .map((cells, index) => ({ cells, line: first + index }))
    .filter(row => row.cells.some(v => cellText(v) !== ''))
}

function previewImport(filePath) {
  const wb = XLSX.readFile(filePath, { cellDates: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const raw = sheetRows(ws)
  if (!raw.length) return { rows: [], errors: ['The sheet is empty.'] }

  const headerRow = raw[0].cells.map(normalizeHeader)
  const idx = {}
  headerRow.forEach((h, i) => { if (h) idx[h] = i })
  if (idx.serial == null) {
    return { rows: [], errors: ['No "Serial number" column found. Use the downloaded template.'] }
  }

  // Fields the import may set/update. Status and assignee are deliberately
  // excluded — those are owned by the assign/return workflow.
  const UPDATABLE = ['type', 'management_system', 'make_model', 'city', 'country', 'onboard_date', 'notes']

  const seenInFile = new Set()
  const existing = new Map()
  for (const a of db._db().prepare(
    'SELECT id, serial, type, management_system, make_model, city, country, onboard_date, notes FROM assets'
  ).all()) {
    existing.set(a.serial.toLowerCase(), a)
  }

  const rows = []
  for (let i = 1; i < raw.length; i++) {
    const { cells: r, line } = raw[i]
    const get = k => (idx[k] != null ? cellText(r[idx[k]]) : '')
    const onboard = idx.onboard_date != null ? formatDateCell(r[idx.onboard_date]) : ''
    const row = {
      serial: get('serial'),
      type: get('type'),
      management_system: normalizeManagementValue(get('management_system'), ''),
      make_model: get('make_model'),
      city: get('city'),
      country: get('country'),
      onboard_date: onboard,
      notes: get('notes')
    }

    const problems = []
    if (!row.serial) problems.push('missing serial')
    if (row.serial && seenInFile.has(row.serial.toLowerCase())) problems.push('duplicate in file')
    if (row.type && !db.TYPES.includes(row.type)) problems.push(`unknown type "${row.type}"`)
    if (row.management_system && !db.MANAGEMENT_SYSTEMS.includes(row.management_system)) {
      problems.push(`unknown management system "${row.management_system}"`)
    }
    if (row.serial) seenInFile.add(row.serial.toLowerCase())

    // Decide what this row will do: error / new / update / unchanged.
    let mode = 'new'
    const changes = []
    if (problems.length) {
      mode = 'error'
    } else {
      const ex = existing.get(row.serial.toLowerCase())
      if (ex) {
        // Only non-empty incoming values that differ count as a change.
        for (const f of UPDATABLE) {
          if (row[f] !== '' && row[f] !== (ex[f] || '')) changes.push(f)
        }
        mode = changes.length ? 'update' : 'unchanged'
      }
    }
    const expected = mode === 'update' ? existing.get(row.serial.toLowerCase()) : undefined
    rows.push({ line, ...row, expected, problems, mode, changes, ok: mode === 'new' || mode === 'update' })
  }

  return {
    rows,
    newCount: rows.filter(r => r.mode === 'new').length,
    updateCount: rows.filter(r => r.mode === 'update').length,
    unchangedCount: rows.filter(r => r.mode === 'unchanged').length,
    errorCount: rows.filter(r => r.mode === 'error').length,
    errors: []
  }
}

function applyImportRows(rows, totals, apply) {
  const handle = db._db()
  const find = handle.prepare('SELECT * FROM assets WHERE serial = ? COLLATE NOCASE')
  const result = { ...totals, applied: 0, unchanged: 0, failures: [] }
  // Nested transactions are SQLite savepoints: roll back the whole device, including audit and history.
  const applyOne = handle.transaction(row => {
    if (row.mode === 'error') throw new Error(row.problems.join('; '))
    const existing = find.get(row.serial)
    if (row.expected && (!existing || Object.entries(row.expected).some(([k,v]) => existing[k] !== v))) {
      throw new Error('Device changed since preview. Preview the file again.')
    }
    return apply(row, existing)
  })
  handle.transaction(() => {
    for (const row of rows) {
      if (row.mode === 'unchanged') { result.unchanged++; continue }
      let events
      try { events = applyOne(row) }
      catch (error) {
        if (error.code && !error.code.startsWith('SQLITE_CONSTRAINT')) throw error
        result.failures.push({ line: row.line, serial: row.serial, reason: error.message })
        continue
      }
      for (const event of events) result[event]++
      result.applied++
    }
  }).immediate()
  return { ...result, skipped: rows.length - result.applied }
}

function updateImportFields(existing, row) {
  if (!existing) throw new Error('Device no longer exists. Preview the file again.')
  const source = row.updateFields || row
  const fields = {}
  for (const k of TEMPLATE_COLUMNS) {
    if (k !== 'serial' && source[k] != null && source[k] !== '' && source[k] !== existing[k]) fields[k] = source[k]
  }
  if (!Object.keys(fields).length) return false
  db.editAsset(existing.id, fields, 'Excel import')
  return true
}

function confirmImport(rows) {
  return applyImportRows(rows, { inserted: 0, updated: 0 }, (row, existing) => {
    if (row.mode === 'new') { db.createAsset({ ...row, reason: 'Created from stock Excel import' }); return ['inserted'] }
    if (row.mode !== 'update') throw new Error('Unrecognised import action. Preview the file again.')
    updateImportFields(existing, row)
    return ['updated']
  })
}

// --- Export -----------------------------------------------------------------
function styleSheet(ws, rows, headers) {
  ws['!cols'] = autoWidth(rows, headers)
  ws['!freeze'] = { xSplit: 0, ySplit: 1 }
}

function exportRegister(filePath, filters) {
  const rows = db.registerRows(filters)
  const headers = {
    serial: 'Serial number', type: 'Type', management_system: 'Management system', make_model: 'Make / model',
    city: 'City', country: 'Country',
    onboard_date: 'Onboard date', status: 'Status', assignee: 'Assigned to',
    assignee_email: 'Assignee email', notes: 'Notes', assigned_date: 'Assigned date', date_source: 'Assigned date source'
  }
  const keys = Object.keys(headers)
  const data = rows.map(r => Object.fromEntries(keys.map(k => [headers[k], r[k] == null ? '' : r[k]])))
  const ws = XLSX.utils.json_to_sheet(data, { header: keys.map(k => headers[k]) })
  styleSheet(ws, rows, headers)

  // Summary sheet — reflects the filters that were applied and breaks down only
  // the exported (filtered) rows.
  const labels = {
    search: 'Search text', status: 'Status', type: 'Type', management_system: 'Management system', model: 'Make / model',
    country: 'Country', city: 'City', activeOnly: 'Active only'
  }
  const applied = Object.keys(labels)
    .filter(k => filters && filters[k])
    .map(k => [labels[k], k === 'activeOnly' ? 'Yes' : filters[k]])
  const tally = (col) => {
    const m = {}
    for (const r of rows) { const v = r[col] || '(none)'; m[v] = (m[v] || 0) + 1 }
    return Object.entries(m).sort((a, b) => b[1] - a[1])
  }
  const summary = [
    ['Asset register export', ''],
    ['Generated', db.today()],
    ['Assets in this export', rows.length],
    ['', ''],
    ['Filters applied', applied.length ? '' : 'none (all assets)'],
    ...applied,
    ['', ''],
    ['By status', ''],
    ...tally('status'),
    ['', ''],
    ['By type', ''],
    ...tally('type')
  ]
  const sumWs = XLSX.utils.aoa_to_sheet(summary)
  sumWs['!cols'] = [{ wch: 26 }, { wch: 18 }]

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sumWs, 'Summary')
  XLSX.utils.book_append_sheet(wb, ws, 'Assets')
  XLSX.writeFile(wb, filePath)
  return { count: rows.length }
}

function exportHistory(filePath) {
  const rows = db._db().prepare(`
    SELECT a.serial, a.type, a.make_model,
           h.assignee, h.assignee_email, h.assigned_date, h.date_source, h.return_date, h.notes
    FROM assignment_history h JOIN assets a ON a.id = h.asset_id
    ORDER BY a.serial, h.assigned_date
  `).all()
  const headers = {
    serial: 'Serial number', type: 'Type', make_model: 'Make / model',
    assignee: 'Assigned to', assignee_email: 'Assignee email', assigned_date: 'Assigned date',
    date_source: 'Assigned date source', return_date: 'Return date', notes: 'Notes'
  }
  const keys = Object.keys(headers)
  const data = rows.map(r => Object.fromEntries(
    keys.map(k => [headers[k], k === 'return_date' && !r[k] ? 'still assigned' : (r[k] == null ? '' : r[k])])
  ))
  const ws = XLSX.utils.json_to_sheet(data, { header: keys.map(k => headers[k]) })
  styleSheet(ws, rows, headers)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Assignment history')
  XLSX.writeFile(wb, filePath)
  return { count: rows.length }
}

// === Assigned-devices import ===============================================
// A second import flow for lists of devices already assigned to people.
// One sheet row may carry a primary serial and an additional serial; each
// becomes its own asset, both assigned to the same user/date.
const ASSIGNED_COLUMNS = [
  'user', 'email', 'serial', 'date', 'type', 'management_system', 'make_model', 'city', 'country',
  'onboard_date', 'notes', 'serial2', 'type2', 'make_model2'
]
const ASSIGNED_HEADERS = {
  user: 'User name',
  email: 'Mail ID',
  serial: 'Serial number',
  date: 'Day when system is assigned',
  type: 'Type (optional)',
  management_system: 'Management system (Jamf/Intune/None)',
  make_model: 'Make / model',
  city: 'City',
  country: 'Country',
  onboard_date: 'Onboard date (optional)',
  notes: 'Asset notes (optional)',
  serial2: 'Additional device serial number',
  type2: 'Additional device type (optional)',
  make_model2: 'Additional device make / model'
}

function writeAssignedTemplate(filePath) {
  const example = {
    user: 'Priya Sharma', email: 'priya.sharma@company.com',
    serial: '5CG1234XYZ', date: '2025-11-02', type: 'Windows Laptop',
    management_system: 'Intune',
    make_model: 'Dell Latitude 7420', city: 'Mumbai', country: 'India',
    onboard_date: '2025-10-25', notes: '',
    serial2: 'PC-44521', type2: 'Windows Desktop', make_model2: 'Dell OptiPlex'
  }
  const ws = XLSX.utils.json_to_sheet([example], { header: ASSIGNED_COLUMNS })
  XLSX.utils.sheet_add_aoa(ws, [ASSIGNED_COLUMNS.map(c => ASSIGNED_HEADERS[c])], { origin: 'A1' })
  ws['!cols'] = autoWidth([example], ASSIGNED_HEADERS)
  ws['!freeze'] = { xSplit: 0, ySplit: 1 }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Assigned devices')
  XLSX.writeFile(wb, filePath)
}

function normalizeAssignedHeader(h) {
  const s = String(h || '').toLowerCase().trim()
  // Order matters: catch the "additional" serial before the plain serial.
  const additional = s.includes('additional') || s.includes('second') || s.includes('extra') || /\b2\b/.test(s)
  if (additional) {
    if (s.includes('serial') || s.includes('asset tag')) return 'serial2'
    if (s.startsWith('type') || s.includes('device type')) return 'type2'
    if (s.startsWith('make') || s.includes('model')) return 'make_model2'
    if (s.startsWith('city')) return 'city2'
    if (s.startsWith('country')) return 'country2'
    if (s.startsWith('onboard')) return 'onboard_date2'
    if (s.startsWith('note')) return 'notes2'
  }
  if (s.includes('mail') || s.includes('email')) return 'email'
  if (s.includes('management') || s.includes('mdm')) return 'management_system'
  if (s.includes('user') || s.includes('name') || s.includes('employee')) return 'user'
  if (s.includes('serial') || s.includes('asset tag')) return 'serial'
  if (s.startsWith('type') || s.includes('device type')) return 'type'
  if (s.startsWith('make') || s.includes('model')) return 'make_model'
  if (s.startsWith('city')) return 'city'
  if (s.startsWith('country')) return 'country'
  if (s.startsWith('onboard')) return 'onboard_date'
  if (s.startsWith('note')) return 'notes'
  if (s.includes('date') || s.startsWith('day') || s.includes('assign')) return 'date'
  return null
}

function previewAssignedImport(filePath, primaryType, additionalType) {
  const wb = XLSX.readFile(filePath, { cellDates: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const raw = sheetRows(ws)
  if (!raw.length) return { rows: [], errors: ['The sheet is empty.'] }

  const idx = {}
  raw[0].cells.map(normalizeAssignedHeader).forEach((h, i) => { if (h && idx[h] == null) idx[h] = i })
  if (idx.serial == null) return { rows: [], errors: ['No "Serial number" column found.'] }
  if (idx.user == null) return { rows: [], errors: ['No "User name" column found.'] }

  const seen = new Set()
  const existing = new Map()
  for (const a of db._db().prepare(
    'SELECT id, serial, type, management_system, make_model, city, country, onboard_date, notes, status, assignee, assignee_email FROM assets'
  ).all()) {
    existing.set(a.serial.toLowerCase(), a)
  }

  const ptype = db.TYPES.includes(primaryType) ? primaryType : 'Windows Laptop'
  const atype = db.TYPES.includes(additionalType) ? additionalType : 'Windows Desktop'
  const editable = ['type', 'management_system', 'make_model', 'city', 'country', 'onboard_date', 'notes']
  const entries = []
  for (let i = 1; i < raw.length; i++) {
    const { cells: r, line } = raw[i]
    const get = k => (idx[k] != null ? cellText(r[idx[k]]) : '')
    const date = idx.date != null ? formatDateCell(r[idx.date]) : ''
    const user = get('user')
    const email = get('email')

    const shared = {
      city: get('city'),
      country: get('country')
    }
    const primaryDetails = {
      type: normalizeTypeValue(get('type'), ptype),
      management_system: normalizeManagementValue(get('management_system'), 'None'),
      make_model: get('make_model'),
      city: shared.city,
      country: shared.country,
      onboard_date: idx.onboard_date != null ? formatDateCell(r[idx.onboard_date]) : '',
      notes: get('notes')
    }
    const additionalDetails = {
      type: normalizeTypeValue(get('type2'), atype),
      management_system: 'None',
      make_model: get('make_model2'),
      city: get('city2') || shared.city,
      country: get('country2') || shared.country,
      onboard_date: idx.onboard_date2 != null ? formatDateCell(r[idx.onboard_date2]) : primaryDetails.onboard_date,
      notes: get('notes2')
    }

    const addEntry = (serial, details, explicitType, explicitManagement) => {
      if (!serial) return
      const problems = []
      if (!user) problems.push('missing user name')
      if (seen.has(serial.toLowerCase())) problems.push('duplicate serial in file')
      seen.add(serial.toLowerCase())
      const ex = existing.get(serial.toLowerCase())
      let mode = 'assign-new'
      let currentAssignee = null
      let type = details.type
      let managementSystem = details.management_system
      const incoming = { ...details }
      if (ex && !explicitType) {
        type = ex.type
        incoming.type = ''
      }
      if (ex && !explicitManagement) {
        managementSystem = ex.management_system || 'None'
        incoming.management_system = ''
      }
      if (incoming.type && !db.TYPES.includes(incoming.type)) problems.push(`unknown type "${incoming.type}"`)
      if (incoming.management_system && !db.MANAGEMENT_SYSTEMS.includes(incoming.management_system)) {
        problems.push(`unknown management system "${incoming.management_system}"`)
      }

      const changes = []
      if (problems.length) {
        mode = 'error'
      } else if (ex) {
        currentAssignee = ex.assignee
        for (const f of editable) {
          if (incoming[f] !== '' && incoming[f] != null && incoming[f] !== (ex[f] || '')) changes.push(f)
        }
        if (ex.status === 'In stock') mode = 'assign'
        else if (ex.status === 'Assigned') {
          mode = sameText(ex.assignee, user) && sameText(ex.assignee_email, email)
            ? (changes.length ? 'update' : 'unchanged')
            : 'reassign'
        }
        else { mode = 'error'; problems.push(`asset is "${ex.status}"`) }
      }
      entries.push({
        line, serial, expected: ex, type, management_system: managementSystem, make_model: details.make_model, city: details.city,
        country: details.country, onboard_date: details.onboard_date, notes: details.notes,
        assignee: user, email, date: date || '', mode, problems, currentAssignee,
        changes, updateFields: incoming, ok: mode !== 'error'
      })
    }

    if (!get('serial') && !get('serial2')) {
      entries.push({ line, serial: '', mode: 'error', problems: ['missing serial'], changes: [], ok: false })
    }
    addEntry(get('serial'), primaryDetails, !!get('type'), !!get('management_system'))
    addEntry(get('serial2'), additionalDetails, !!get('type2'), false)
  }

  return {
    rows: entries,
    newCount: entries.filter(e => e.mode === 'assign-new').length,
    assignCount: entries.filter(e => e.mode === 'assign').length,
    reassignCount: entries.filter(e => e.mode === 'reassign').length,
    updateCount: entries.filter(e => e.mode === 'update').length,
    detailUpdateCount: entries.filter(e => e.mode !== 'assign-new' && e.mode !== 'error' && e.changes.length).length,
    unchangedCount: entries.filter(e => e.mode === 'unchanged').length,
    errorCount: entries.filter(e => e.mode === 'error').length,
    applyCount: entries.filter(e => ['assign-new', 'assign', 'reassign', 'update'].includes(e.mode)).length,
    errors: []
  }
}

function confirmAssignedImport(rows) {
  return applyImportRows(rows, { created: 0, assigned: 0, reassigned: 0, updated: 0 }, (row, existing) => {
    const events = []
    let id
    if (row.mode === 'assign-new') {
      id = db.createAsset({ ...row, reason: 'Created from assigned-devices Excel import' })
      events.push('created')
    } else if (['update', 'assign', 'reassign'].includes(row.mode)) {
      if (updateImportFields(existing, row)) events.push('updated')
      id = existing.id
    } else throw new Error('Unrecognised import action. Preview the file again.')
    if (row.mode !== 'update') {
      db.importAssign(id, { assignee: row.assignee, assignee_email: row.email, assigned_date: row.date })
      events.push(row.mode === 'reassign' ? 'reassigned' : 'assigned')
    }
    return events
  })
}

module.exports = {
  writeTemplate, previewImport, confirmImport,
  writeAssignedTemplate, previewAssignedImport, confirmAssignedImport,
  exportRegister, exportHistory
}
