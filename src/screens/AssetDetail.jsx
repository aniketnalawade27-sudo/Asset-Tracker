import React, { useState, useEffect, useCallback } from 'react'
import { api } from '../api.js'
import { Badge, Modal, useToast } from '../components.jsx'

export default function AssetDetail({ meta, id, rev, onBack, onChanged }) {
  const [data, setData] = useState(null)
  const [action, setAction] = useState(null) // 'assign'|'return'|'repair'|'lost'|'retire'|'stock'|'edit'
  const toast = useToast()

  const load = useCallback(async () => { setData(await api.getAsset(id)) }, [id])
  useEffect(() => { load() }, [load, rev])

  if (!data) return <p className="muted">Loading…</p>
  if (!data.asset) return <p className="muted">Asset not found.</p>
  const a = data.asset

  const done = (msg) => { setAction(null); toast(msg); load(); onChanged() }

  return (
    <div>
      <a className="back" onClick={onBack} style={{ cursor: 'pointer' }}>← Back to dashboard</a>

      <div className="detail-head">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mono" style={{ fontSize: 18, fontWeight: 600 }}>{a.serial}</span>
            <Badge status={a.status} />
          </div>
          <div className="muted" style={{ marginTop: 4 }}>
            {a.make_model || 'No model'} · {a.type}
            {a.onboard_date ? ` · onboarded ${a.onboard_date}` : ''}
          </div>
        </div>
        <div className="detail-actions">
          {a.status === 'In stock' && <button className="primary" onClick={() => setAction('assign')}>Assign</button>}
          {a.status === 'Assigned' && <button className="primary" onClick={() => setAction('return')}>Return</button>}
          {a.status !== 'Retired' && a.status !== 'In repair' && <button onClick={() => setAction('repair')}>Send to repair</button>}
          {(a.status === 'In repair' || a.status === 'Lost/stolen') && <button onClick={() => setAction('stock')}>Return to stock</button>}
          {a.status !== 'Lost/stolen' && a.status !== 'Retired' && <button onClick={() => setAction('lost')}>Mark lost/stolen</button>}
          {a.status !== 'Retired' && <button onClick={() => setAction('retire')}>Retire</button>}
          <button onClick={() => setAction('edit')}>Edit</button>
        </div>
      </div>

      <dl className="kv card">
        <dt>Serial number</dt><dd className="mono">{a.serial}</dd>
        <dt>Type</dt><dd>{a.type}</dd>
        <dt>Management system</dt><dd>{a.management_system || 'None'}</dd>
        <dt>Make / model</dt><dd>{a.make_model || <span className="muted">—</span>}</dd>
        <dt>Status</dt><dd><Badge status={a.status} /></dd>
        <dt>Assigned to</dt><dd>{a.assignee || <span className="muted">—</span>}</dd>
        <dt>Assignee email</dt><dd>{a.assignee_email || <span className="muted">—</span>}</dd>
        <dt>City</dt><dd>{a.city || <span className="muted">—</span>}</dd>
        <dt>Country</dt><dd>{a.country || <span className="muted">—</span>}</dd>
        <dt>Onboard date</dt><dd>{a.onboard_date || <span className="muted">—</span>}</dd>
        <dt>Notes</dt><dd>{a.notes || <span className="muted">—</span>}</dd>
      </dl>

      <div className="section-title">Assignment history</div>
      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead><tr>
            <th style={{ width: '28%' }}>Assigned to</th>
            <th style={{ width: '18%' }}>From</th>
            <th style={{ width: '18%' }}>To</th>
            <th>Notes</th>
          </tr></thead>
          <tbody>
            {data.history.map((h) => (
              <tr key={h.id}>
                <td>{h.assignee}{h.assignee_email && <div className="muted" style={{ fontSize: 12 }}>{h.assignee_email}</div>}</td>
                <td>{h.assigned_date}</td>
                <td>{h.return_date || <span style={{ color: '#185fa5' }}>current</span>}</td>
                <td className="muted">{h.notes || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.history.length === 0 && <div className="empty">No assignment history yet.</div>}
      </div>

      <div className="section-title">Audit trail</div>
      <div className="audit">
        {data.audit.map((e) => (
          <div className="row" key={e.id}>
            {e.at} · {e.actor} · {e.action}
            {e.field ? <> · <b>{e.field}</b></> : null}
            {e.old_value != null || e.new_value != null
              ? <> : {e.old_value ?? '∅'} → <b>{e.new_value ?? '∅'}</b></> : null}
          </div>
        ))}
        {data.audit.length === 0 && <span className="muted">No activity recorded.</span>}
      </div>

      {action && <ActionModal
        action={action}
        asset={a}
        currentAssignment={data.history.find((h) => !h.return_date)}
        meta={meta}
        onClose={() => setAction(null)}
        onReload={async () => { await load(); setAction(null) }}
        onDone={done}
      />}
    </div>
  )
}

// ---------------------------------------------------------------------------
function ActionModal({ action, asset: displayedAsset, currentAssignment: displayedAssignment, meta, onClose, onDone, onReload }) {
  const [{ asset, currentAssignment }] = useState(() => ({ asset: displayedAsset, currentAssignment: displayedAssignment }))
  const [conflict, setConflict] = useState(false)
  const [assignee, setAssignee] = useState('')
  const [email, setEmail] = useState('')
  const [date, setDate] = useState(meta.today)
  const [notes, setNotes] = useState('')
  const [edit, setEdit] = useState({
    serial: asset.serial, type: asset.type, make_model: asset.make_model || '',
    management_system: asset.management_system || 'None',
    city: asset.city || '', country: asset.country || '',
    onboard_date: asset.onboard_date || '', notes: asset.notes || ''
  })
  const [assignmentEdit, setAssignmentEdit] = useState({
    assignee: asset.assignee || '',
    assignee_email: asset.assignee_email || '',
    assigned_date: currentAssignment?.assigned_date || meta.today
  })
  const [editReason, setEditReason] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const text = (v) => String(v || '').trim()
  const assetEditChanged = ['serial', 'type', 'management_system', 'make_model', 'city', 'country', 'onboard_date', 'notes']
    .some((k) => text(edit[k]) !== text(asset[k]))
  const assignmentEditChanged = asset.status === 'Assigned' && (
    text(assignmentEdit.assignee) !== text(asset.assignee) ||
    text(assignmentEdit.assignee_email) !== text(asset.assignee_email) ||
    text(assignmentEdit.assigned_date) !== text(currentAssignment?.assigned_date)
  )
  const editChanged = assetEditChanged || assignmentEditChanged

  const run = async (fn, msg) => {
    setErr(''); setBusy(true)
    try { await fn(); onDone(msg) }
    catch (e) { setErr(e.message); setBusy(false) }
  }

  if (action === 'assign') return (
    <Modal title="Assign asset" subtitle={`Serial ${asset.serial}`} onClose={onClose}>
      <div className="field"><label>Assign to *</label>
        <input autoFocus value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder="Person name or shared resource" /></div>
      <div className="field"><label>Email (optional)</label>
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="user@company.com" /></div>
      <div className="field"><label>Assignment date</label>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
      <div className="field"><label>Reason for change *</label>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      {err && <div className="err">{err}</div>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || !notes.trim()}
          onClick={() => run(() => api.assign(asset.id, { assignee, assignee_email: email, assigned_date: date, notes }), 'Asset assigned')}>Assign</button>
      </div>
    </Modal>
  )

  if (action === 'return') return (
    <Modal title="Return asset" subtitle={`Currently with ${asset.assignee || '—'}`} onClose={onClose}>
      <div className="field"><label>Return date</label>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
      <div className="field"><label>Reason for change *</label>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Condition, reason, etc." /></div>
      {err && <div className="err">{err}</div>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || !notes.trim()}
          onClick={() => run(() => api.returnAsset(asset.id, { return_date: date, notes }), 'Asset returned to stock')}>Return to stock</button>
      </div>
    </Modal>
  )

  if (action === 'stock') return (
    <Modal title="Return to stock" subtitle={`Move "${asset.status}" asset back to available stock`} onClose={onClose}>
      <div className="field"><label>Reason for change *</label>
        <input autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      {err && <div className="err">{err}</div>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || !notes.trim()}
          onClick={() => run(() => api.returnToStock(asset.id, { notes }), 'Asset back in stock')}>Confirm</button>
      </div>
    </Modal>
  )

  const stateChange = (status, label, successMsg) => (
    <Modal title={label} subtitle={`Serial ${asset.serial}`} onClose={onClose}>
      <div className="field"><label>Reason / note *</label>
        <textarea autoFocus rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
          placeholder="A note is required for this action." /></div>
      {err && <div className="err">{err}</div>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        <button className={status === 'Retired' || status === 'Lost/stolen' ? 'danger' : 'primary'} disabled={busy || !notes.trim()}
          onClick={() => run(() => api.changeStatus(asset.id, status, { notes }), successMsg)}>{label}</button>
      </div>
    </Modal>
  )

  if (action === 'repair') return stateChange('In repair', 'Send to repair', 'Marked as in repair')
  if (action === 'lost') return stateChange('Lost/stolen', 'Mark lost/stolen', 'Marked lost/stolen')
  if (action === 'retire') return stateChange('Retired', 'Retire asset', 'Asset retired')

  if (action === 'edit') return (
    <Modal title="Edit asset" onClose={onClose}>
      <div className="field"><label>Serial number *</label>
        <input value={edit.serial} onChange={(e) => setEdit({ ...edit, serial: e.target.value })} /></div>
      <div className="field"><label>Type</label>
        <select value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}>
          {meta.types.map((t) => <option key={t}>{t}</option>)}
        </select></div>
      <div className="field"><label>Management system</label>
        <select value={edit.management_system} onChange={(e) => setEdit({ ...edit, management_system: e.target.value })}>
          {meta.managementSystems.map((system) => <option key={system}>{system}</option>)}
        </select></div>
      <div className="field"><label>Make / model</label>
        <input value={edit.make_model} onChange={(e) => setEdit({ ...edit, make_model: e.target.value })} /></div>
      <div style={{ display: 'flex', gap: 10 }}>
        <div className="field" style={{ flex: 1 }}><label>City</label>
          <input value={edit.city} onChange={(e) => setEdit({ ...edit, city: e.target.value })} /></div>
        <div className="field" style={{ flex: 1 }}><label>Country</label>
          <input value={edit.country} onChange={(e) => setEdit({ ...edit, country: e.target.value })} /></div>
      </div>
      <div className="field"><label>Onboard date</label>
        <input type="date" value={edit.onboard_date} onChange={(e) => setEdit({ ...edit, onboard_date: e.target.value })} /></div>
      <div className="field"><label>Notes</label>
        <textarea rows={2} value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></div>
      {asset.status === 'Assigned' && <>
        <div className="section-title" style={{ marginTop: 16 }}>Current assignment</div>
        <div className="field"><label>Assigned to *</label>
          <input value={assignmentEdit.assignee} onChange={(e) => setAssignmentEdit({ ...assignmentEdit, assignee: e.target.value })} /></div>
        <div className="field"><label>Email (optional)</label>
          <input value={assignmentEdit.assignee_email} onChange={(e) => setAssignmentEdit({ ...assignmentEdit, assignee_email: e.target.value })} /></div>
        <div className="field"><label>Assignment date</label>
          <input type="date" value={assignmentEdit.assigned_date} onChange={(e) => setAssignmentEdit({ ...assignmentEdit, assigned_date: e.target.value })} /></div>
      </>}
      <div className="field"><label>Reason for change *</label>
        <textarea rows={3} value={editReason} onChange={(e) => setEditReason(e.target.value)}
          placeholder="Why are you making this change?" /></div>
      {err && <div className="err" role="alert">{err}</div>}
      {conflict && <div className="inline-alert" role="alert">This device changed after you opened it. Nothing from your edit was saved.
        Your draft is still in the form. Reload the device to discard it and review the saved changes.</div>}
      <div className="modal-actions">
        <button disabled={busy} onClick={onClose}>Cancel</button>
        {conflict ? <button className="primary" disabled={busy} onClick={async () => {
          setBusy(true)
          try { await onReload() } catch (e) { setErr(e.message); setBusy(false) }
        }}>Discard draft and reload</button> :
        <button className="primary" disabled={busy || !editChanged || !editReason.trim()}
          onClick={async () => {
            setErr(''); setBusy(true)
            try {
              const fields = Object.fromEntries(Object.entries(edit).filter(([k,v]) => text(v) !== text(asset[k])))
              const result = await api.saveAssetEdit({ id: asset.id, revision: asset.edit_revision, fields,
                assignment: assignmentEditChanged ? assignmentEdit : null, reason: editReason })
              if (result.conflict) { setConflict(true); setBusy(false); return }
              onDone('Asset updated')
            } catch (e) { setErr(e.message); setBusy(false) }
          }}>Save changes</button>}
      </div>
    </Modal>
  )

  return null
}
