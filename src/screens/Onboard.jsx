import React, { useState } from 'react'
import { api } from '../api.js'
import { useToast } from '../components.jsx'

function FailedRows({ rows }) {
  return <div className="table-frame" style={{ maxHeight: 260, overflow: 'auto' }}>
    <table aria-label="Devices not imported"><thead><tr><th>Excel row</th><th>Serial number</th><th>Reason</th></tr></thead>
      <tbody>{rows.map((r,i) => <tr key={i}><td>{r.line}</td><td className="mono">{r.serial || '(missing)'}</td>
        <td>{r.reason || r.problems?.join('; ')}</td></tr>)}</tbody></table>
  </div>
}

export default function Onboard({ meta, initialAsset, onDone, onCancel }) {
  const toast = useToast()
  const jamfReview = initialAsset?.source === 'jamf-only'
  const intuneReview = initialAsset?.source === 'intune-only'
  const reviewing = jamfReview || intuneReview
  const [form, setForm] = useState({
    serial: '', type: 'Windows Laptop', management_system: 'None', make_model: '', city: '', country: '',
    onboard_date: meta.today, notes: '', reason: '', assign_now: false, assignee: '', assignee_email: '',
    assigned_date: meta.today, assignment_notes: '', ...initialAsset
  })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  // Bulk import state
  const [bulkMode, setBulkMode] = useState('stock')   // 'stock' | 'assigned'
  const [preview, setPreview] = useState(null)         // stock preview
  const [aPreview, setAPreview] = useState(null)       // assigned preview
  const [primaryType, setPrimaryType] = useState('Windows Laptop')
  const [additionalType, setAdditionalType] = useState('Windows Desktop')
  const [importing, setImporting] = useState(false)

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  const save = async () => {
    setErr(''); setBusy(true)
    try {
      if (intuneReview) {
        const result = await api.importIntune({ revision: initialAsset.revision, rows: [{
          ...form, name: form.assignee, email: form.assignee_email
        }] })
        if (!result.created) throw new Error('This device is no longer Intune only. Cancel to refresh the review queue.')
        toast('Intune device added')
        onDone(result.id)
        return
      }
      const result = jamfReview
        ? await api.createJamfOnlyAsset(initialAsset.notification_id, form)
        : await api.createAsset(form)
      toast(jamfReview
        ? (form.assign_now ? 'Jamf Mac added and assigned' : 'Jamf Mac added in stock')
        : 'Asset added')
      onDone(jamfReview ? result?.id : undefined)
    }
    catch (e) { setErr(e.message); setBusy(false) }
  }

  const [result, setResult] = useState(null)
  const switchMode = (m) => { setBulkMode(m); setPreview(null); setAPreview(null); setResult(null); setErr('') }
  const finish = (res, parts) => {
    setPreview(null); setAPreview(null); setImporting(false); setErr('')
    if (res.failures.length) { setResult(res); return }
    toast(parts.length ? 'Import done: ' + parts.join(', ') : 'Nothing to import')
    onDone()
  }

  // --- Stock import ---
  const pickFile = async () => {
    setErr('')
    const res = await api.pickImportFile()
    if (res.canceled) return
    setResult(null)
    if (res.preview.errors?.length) { setErr(res.preview.errors.join(' ')); setPreview(null); return }
    setPreview(res.preview)
  }
  const confirmImport = async () => {
    setImporting(true)
    try {
      const res = await api.confirmImport(preview.rows)
      const parts = []
      if (res.inserted) parts.push(`${res.inserted} added`)
      if (res.updated) parts.push(`${res.updated} updated`)
      finish(res, parts)
    } catch (e) { setErr(e.message); setImporting(false) }
  }

  // --- Assigned-devices import ---
  const pickAssignedFile = async () => {
    setErr('')
    const res = await api.pickAssignedImportFile(primaryType, additionalType)
    if (res.canceled) return
    setResult(null)
    if (res.preview.errors?.length) { setErr(res.preview.errors.join(' ')); setAPreview(null); return }
    setAPreview(res.preview)
  }
  const confirmAssigned = async () => {
    setImporting(true)
    try {
      const res = await api.confirmAssignedImport(aPreview.rows)
      const parts = []
      if (res.created) parts.push(`${res.created} created`)
      if (res.assigned) parts.push(`${res.assigned} assigned`)
      if (res.reassigned) parts.push(`${res.reassigned} reassigned`)
      if (res.updated) parts.push(`${res.updated} details updated`)
      finish(res, parts)
    } catch (e) { setErr(e.message); setImporting(false) }
  }

  return (
    <div className={reviewing ? 'cols onboard-review' : 'cols'}>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>{intuneReview ? 'Review and add Intune device' : jamfReview ? 'Review and add Jamf Mac' : 'Add a single asset'}</h3>
        <div className="field"><label>Serial number *</label>
          <input autoFocus={!reviewing} readOnly={reviewing} value={form.serial}
            onChange={set('serial')} placeholder="e.g. 5CG1234XYZ" /></div>
        <div className="field"><label>Type</label>
          <select value={form.type} onChange={set('type')}>
            {meta.types.map((t) => <option key={t}>{t}</option>)}
          </select></div>
        <div className="field"><label>Management system</label>
          <select disabled={intuneReview} value={form.management_system} onChange={set('management_system')}>
            {(intuneReview ? ['Intune'] : meta.managementSystems).map((system) => <option key={system}>{system}</option>)}
          </select></div>
        <div className="field"><label>Make / model</label>
          <input value={form.make_model} onChange={set('make_model')} placeholder="e.g. Dell Latitude 7420" /></div>
        <div style={{ display: 'flex', gap: 10 }}>
          <div className="field" style={{ flex: 1 }}><label>City</label>
            <input value={form.city} onChange={set('city')} placeholder="e.g. London" /></div>
          <div className="field" style={{ flex: 1 }}><label>Country</label>
            <input value={form.country} onChange={set('country')} placeholder="e.g. United Kingdom" /></div>
        </div>
        <div className="field"><label>Onboard date</label>
          <input type="date" value={form.onboard_date} onChange={set('onboard_date')} /></div>
        <div className="field"><label>Notes (optional)</label>
          <textarea rows={2} value={form.notes} onChange={set('notes')} /></div>
        {reviewing && <>
          <div className="section-title">Current assignment</div>
          {intuneReview ? <label className="field">Status
            <select value={form.status} onChange={set('status')}>
              <option>Assigned</option><option>In stock</option>
            </select></label> : <label className="check-row">
            <input type="checkbox" checked={form.assign_now}
              onChange={(e) => setForm({ ...form, assign_now: e.target.checked })} />
            Assign this asset to a user
          </label>}
          {(intuneReview ? form.status !== 'In stock' : form.assign_now) && <>
            <div className="field"><label>User name *</label>
              <input value={form.assignee} onChange={set('assignee')} /></div>
            <div className="field"><label>User email *</label>
              <input type="email" value={form.assignee_email} onChange={set('assignee_email')} /></div>
            <div className="field"><label>Known handover date (blank uses import date)</label>
              <input type="date" value={form.assigned_date} onChange={set('assigned_date')} /></div>
            <div className="field"><label>Assignment notes (optional)</label>
              <textarea rows={2} value={form.assignment_notes} onChange={set('assignment_notes')} /></div>
          </>}
        </>}
        {err && !preview && !aPreview && <div className="err">{err}</div>}
        {!reviewing && <label className="field">Reason for adding device *
          <textarea rows={2} value={form.reason} onChange={set('reason')}/></label>}
        <div className="form-actions">
          {onCancel && <button disabled={busy} onClick={onCancel}>Cancel</button>}
          <button className="primary" disabled={busy || (!reviewing && !form.reason.trim())} onClick={save}>
            {busy ? 'Saving...' : intuneReview ? 'Add asset' : (jamfReview
              ? (form.assign_now ? 'Add assigned asset' : 'Add in-stock asset')
              : 'Save asset')}
          </button>
        </div>
      </div>

      {!reviewing && <div className="card">
        <h3 style={{ marginTop: 0 }}>Bulk import from Excel</h3>
        <div className="nav" style={{ marginBottom: 12 }}>
          <button disabled={importing} className={bulkMode === 'stock' ? 'active' : ''} onClick={() => switchMode('stock')}>Stock (unassigned)</button>
          <button disabled={importing} className={bulkMode === 'assigned' ? 'active' : ''} onClick={() => switchMode('assigned')}>Assigned devices</button>
        </div>

        {result && <section aria-label="Import result"><h3>Import result</h3>
          <p role="status">{result.applied} applied · {result.unchanged} unchanged · {result.failures.length} failed</p>
          <FailedRows rows={result.failures}/><div className="form-actions"><button onClick={()=>onDone()}>Done</button></div>
        </section>}
        {!result && (preview || aPreview)?.errorCount > 0 && <details open>
          <summary>Rows that cannot be imported</summary><FailedRows rows={(preview || aPreview).rows.filter(r=>r.mode === 'error')}/>
        </details>}
        {err && (preview || aPreview) && <div role="alert" className="err">{err}</div>}
        {bulkMode === 'stock' && <>
          <p className="muted" style={{ marginTop: 0 }}>
            Add or update assets that are in stock. Existing serials are updated (not duplicated).
          </p>
          <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
            <button onClick={() => api.downloadTemplate()}>Download template</button>
            <button className="primary" onClick={pickFile}>Choose file…</button>
          </div>
          {!preview && <div className="dropzone">Select an .xlsx, .xls or .csv file to preview.</div>}
          {err && !preview && <div className="err">{err}</div>}
          {preview && (() => {
            const willApply = preview.newCount + preview.updateCount
            return (
            <div>
              <p style={{ marginBottom: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="pill-ok">{preview.newCount} new</span>
                {preview.updateCount > 0 && <span style={{ color: '#185fa5' }}>· {preview.updateCount} to update</span>}
                {preview.unchangedCount > 0 && <span className="muted">· {preview.unchangedCount} unchanged</span>}
                {preview.errorCount > 0 && <span className="pill-bad">· {preview.errorCount} with problems (skipped)</span>}
              </p>
              <div style={{ maxHeight: 260, overflow: 'auto', border: '0.5px solid var(--border)', borderRadius: 7 }}>
                <table>
                  <thead><tr><th>Serial</th><th>Type</th><th>Management</th><th>Model</th><th>City</th><th>Country</th><th>Action</th></tr></thead>
                  <tbody>
                    {preview.rows.slice(0, 200).map((r, i) => (
                      <tr key={i}>
                        <td className="mono">{r.serial || <span className="muted">—</span>}</td>
                        <td>{r.type || <span className="muted">—</span>}</td>
                        <td>{r.management_system || 'None'}</td>
                        <td>{r.make_model || <span className="muted">—</span>}</td>
                        <td>{r.city || <span className="muted">—</span>}</td>
                        <td>{r.country || <span className="muted">—</span>}</td>
                        <td>
                          {r.mode === 'new' && <span className="pill-ok">new</span>}
                          {r.mode === 'update' && <span style={{ color: '#185fa5' }}>update: {r.changes.join(', ')}</span>}
                          {r.mode === 'unchanged' && <span className="muted">no change</span>}
                          {r.mode === 'error' && <span className="pill-bad">{r.problems.join(', ')}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.rows.length > 200 && <p className="muted" style={{ fontSize: 12 }}>Showing first 200 of {preview.rows.length}.</p>}
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button onClick={() => setPreview(null)}>Cancel</button>
                <button className="primary" disabled={importing || willApply === 0} onClick={confirmImport}>
                  {preview.updateCount > 0 ? `Import ${preview.newCount} new, update ${preview.updateCount}` : `Import ${preview.newCount} asset${preview.newCount === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
            )
          })()}
        </>}

        {bulkMode === 'assigned' && <>
          <p className="muted" style={{ marginTop: 0 }}>
            Import a list of devices already given to people. Each row creates the asset(s) if missing and assigns them to the user.
            Optional detail columns like type, make / model, city, country, onboard date, and notes are imported too.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div className="field" style={{ flex: '1 1 180px', maxWidth: 220 }}><label>Primary serial is a…</label>
              <select value={primaryType} onChange={(e) => setPrimaryType(e.target.value)}>
                {meta.types.map((t) => <option key={t}>{t}</option>)}
              </select></div>
            <div className="field" style={{ flex: '1 1 180px', maxWidth: 220 }}><label>Additional serial is a…</label>
              <select value={additionalType} onChange={(e) => setAdditionalType(e.target.value)}>
                {meta.types.map((t) => <option key={t}>{t}</option>)}
              </select></div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
            <button onClick={() => api.downloadAssignedTemplate()}>Download template</button>
            <button className="primary" onClick={pickAssignedFile}>Choose file…</button>
          </div>
          {!aPreview && <div className="dropzone">Select your assigned-devices .xlsx to preview.</div>}
          {err && !aPreview && <div className="err">{err}</div>}
          {aPreview && (() => {
            const willApply = aPreview.applyCount ?? (aPreview.newCount + aPreview.assignCount + aPreview.reassignCount + (aPreview.updateCount || 0))
            return (
            <div>
              <p style={{ marginBottom: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="pill-ok">{aPreview.newCount} new + assign</span>
                {aPreview.assignCount > 0 && <span style={{ color: '#185fa5' }}>· {aPreview.assignCount} assign existing</span>}
                {aPreview.reassignCount > 0 && <span style={{ color: '#854F0B' }}>· {aPreview.reassignCount} reassign</span>}
                {aPreview.detailUpdateCount > 0 && <span style={{ color: '#185fa5' }}>· {aPreview.detailUpdateCount} details update</span>}
                {aPreview.unchangedCount > 0 && <span className="muted">· {aPreview.unchangedCount} unchanged</span>}
                {aPreview.errorCount > 0 && <span className="pill-bad">· {aPreview.errorCount} with problems (skipped)</span>}
              </p>
              <div style={{ maxHeight: 260, overflow: 'auto', border: '0.5px solid var(--border)', borderRadius: 7 }}>
                <table>
                  <thead><tr><th>Serial</th><th>Type</th><th>Management</th><th>Model</th><th>Location</th><th>Assign to</th><th>Date</th><th>Action</th></tr></thead>
                  <tbody>
                    {aPreview.rows.slice(0, 200).map((r, i) => (
                      <tr key={i}>
                        <td className="mono">{r.serial}</td>
                        <td>{r.type}</td>
                        <td>{r.management_system || 'None'}</td>
                        <td>{r.make_model || <span className="muted">—</span>}</td>
                        <td>
                          {r.city || r.country ? <>
                            {r.city || <span className="muted">—</span>}
                            {r.country && <div className="muted" style={{ fontSize: 12 }}>{r.country}</div>}
                          </> : <span className="muted">—</span>}
                        </td>
                        <td>
                          {r.assignee || <span className="muted">—</span>}
                          {r.email && <div className="muted" style={{ fontSize: 12 }}>{r.email}</div>}
                        </td>
                        <td>{r.date || <span className="muted">today</span>}</td>
                        <td>
                          {r.mode === 'assign-new' && <span className="pill-ok">create &amp; assign</span>}
                          {r.mode === 'assign' && <span style={{ color: '#185fa5' }}>assign</span>}
                          {r.mode === 'reassign' && <span style={{ color: '#854F0B' }}>reassign (was {r.currentAssignee || '—'})</span>}
                          {r.mode === 'update' && <span style={{ color: '#185fa5' }}>update details</span>}
                          {r.mode === 'unchanged' && <span className="muted">already assigned</span>}
                          {r.mode === 'error' && <span className="pill-bad">{r.problems.join(', ')}</span>}
                          {r.changes?.length > 0 && r.mode !== 'update' && <div className="muted" style={{ fontSize: 12 }}>details: {r.changes.join(', ')}</div>}
                          {r.changes?.length > 0 && r.mode === 'update' && <div className="muted" style={{ fontSize: 12 }}>{r.changes.join(', ')}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {aPreview.rows.length > 200 && <p className="muted" style={{ fontSize: 12 }}>Showing first 200 of {aPreview.rows.length}.</p>}
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button onClick={() => setAPreview(null)}>Cancel</button>
                <button className="primary" disabled={importing || willApply === 0} onClick={confirmAssigned}>
                  Apply {willApply} row{willApply === 1 ? '' : 's'}
                </button>
              </div>
            </div>
            )
          })()}
        </>}
      </div>}
    </div>
  )
}
