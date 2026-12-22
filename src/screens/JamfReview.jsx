import React, { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'
import { Modal, useToast } from '../components.jsx'
import { ReviewHeader, ReviewTabs, ReviewTable, StateBadge, NotificationDetails, displayTime, value } from './ReviewLayout.jsx'

const KIND_LABELS = {
  change_verification: 'AssetFlow change',
  jamf_only: 'Add device',
  missing_from_jamf: 'Missing from Jamf',
  assignment_mismatch: 'Assignment mismatch',
  jamf_assignment_for_stock: 'Stock conflict',
  management_source_mismatch: 'Management source'
}



function jamfAssignment(present, name, email) {
  if (present === 0) return <span className="muted">Not in Jamf</span>
  if (!name && !email) return <span className="muted">No assignee, but present in Jamf</span>
  return value(name, email)
}



export default function JamfReview({ rev, onOpenAsset, onReviewJamfOnlyAsset, onChanged }) {
  const [tab, setTab] = useState('review')
  const [overview, setOverview] = useState(null)
  const [data, setData] = useState({ rows: [], facets: { countries: [], cities: [] } })
  const [summary, setSummary] = useState({ rows: [], latestSync: null, delivery: 'Not configured' })
  const [filters, setFilters] = useState({ search: '', state: '', kind: '', country: '', city: '', status: 'Open' })
  const [selectedId, setSelectedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [closeReason, setCloseReason] = useState('')
  const [importPreview, setImportPreview] = useState(null)
  const [importing, setImporting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toast = useToast()

  const loadOverview = useCallback(async () => {
    const [nextOverview, nextSummary] = await Promise.all([
      api.jamfOverview(),
      api.jamfManagerSummary()
    ])
    setOverview(nextOverview)
    setSummary(nextSummary)
  }, [])

  const loadNotifications = useCallback(async () => {
    setData(await api.listJamfNotifications(filters))
  }, [filters])

  useEffect(() => { loadOverview() }, [loadOverview, rev])
  useEffect(() => { loadNotifications() }, [loadNotifications, rev])
  useEffect(() => {
    if (!selectedId) { setDetail(null); return }
    api.getJamfNotification(selectedId).then(setDetail)
  }, [selectedId])

  const refreshAll = async () => {
    await Promise.all([loadOverview(), loadNotifications()])
    onChanged()
  }

  const sync = async () => {
    setBusy(true); setError('')
    try {
      await api.syncJamf()
      await refreshAll()
      toast('Jamf sync completed')
    } catch (err) {
      setError(err.message)
      await loadOverview().catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  const closeNotification = async () => {
    setBusy(true); setError('')
    try {
      await api.closeJamfNotification(selectedId, closeReason)
      setSelectedId(null); setCloseReason('')
      await refreshAll()
      toast('Notification closed')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const previewJamfImport = async () => {
    setBusy(true); setError('')
    try {
      setImportPreview(await api.previewJamfOnlyImport())
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const confirmJamfImport = async () => {
    setImporting(true); setError('')
    try {
      const result = await api.confirmJamfOnlyImport(importPreview.rows)
      setImportPreview(null)
      await refreshAll()
      const reviewText = result.review ? `; ${result.review} still need review` : ''
      toast(`${result.created} imported: ${result.assigned} assigned, ${result.created - result.assigned} in stock${reviewText}${result.skipped ? '; ' + result.skipped + ' skipped' : ''}`)
    } catch (err) {
      setError(err.message)
    } finally {
      setImporting(false)
    }
  }

  if (!overview) return <p className="muted">Loading...</p>

  return (
    <div className={!importPreview && tab === 'review' ? 'review-queue' : undefined}>
      <ReviewHeader provider="Jamf" synced={overview.lastSync?.completed_at} health={overview.health} connection={overview.connection.label}
        schedule={overview.schedule} count={overview.deviceCount} open={overview.openCount} action={overview.actionCount}>
          <button disabled={busy || importing || !overview.lastSync} onClick={previewJamfImport}>
            Import Jamf-only Macs
          </button>
          <button className="primary" disabled={busy || importing || !overview.connection.ready} onClick={sync}>
            {busy ? 'Working...' : 'Sync Jamf'}
          </button>
      </ReviewHeader>
      {error && <div className="inline-alert">{error}</div>}

      {importPreview ? <JamfImportPreview
        preview={importPreview}
        importing={importing}
        onCancel={() => setImportPreview(null)}
        onConfirm={confirmJamfImport}
      /> : <><ReviewTabs tab={tab} select={setTab} open={overview.openCount} summary={summary.rows.length} />

      {tab === 'review' ? <>
        <div className="toolbar jamf-toolbar">
          <input className="grow" placeholder="Search serial or user"
            value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
          <select aria-label="Notification state" value={filters.state} onChange={(e) => setFilters({ ...filters, state: e.target.value })}>
            <option value="">All states</option>
            <option>Action required</option>
            <option>Awaiting sync</option>
            <option>Review required</option>
          </select>
          <select aria-label="Issue type" value={filters.kind} onChange={(e) => setFilters({ ...filters, kind: e.target.value })}>
            <option value="">All issues</option>
            {Object.entries(KIND_LABELS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </select>
          <select aria-label="Country" value={filters.country} onChange={(e) => setFilters({ ...filters, country: e.target.value })}>
            <option value="">All countries</option>
            {data.facets.countries.map((country) => <option key={country}>{country}</option>)}
          </select>
          <select aria-label="City" value={filters.city} onChange={(e) => setFilters({ ...filters, city: e.target.value })}>
            <option value="">All cities</option>
            {data.facets.cities.map((city) => <option key={city}>{city}</option>)}
          </select>
          <select aria-label="Notification status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
            <option>Open</option>
            <option>Closed</option>
            <option>All</option>
          </select>
        </div>

        <ReviewTable provider="Jamf" empty={!data.rows.length}>
              {data.rows.map((row) => <tr key={row.id}>
                <td>{row.asset_id
                  ? <button type="button" className="asset-serial-link mono strong"
                    title={`Open asset ${row.serial}`} onClick={() => onOpenAsset(row.asset_id)}>
                    {row.serial}
                  </button>
                  : row.kind === 'jamf_only'
                    ? <button type="button" className="asset-serial-link mono strong"
                      title={`Review and add ${row.serial}`} onClick={() => onReviewJamfOnlyAsset(row)}>
                      {row.serial}
                    </button>
                  : <span className="mono strong">{row.serial}</span>}
                  <span className="subvalue">{row.make_model || row.type || 'Mac'}</span></td>
                <td><strong>{row.title}</strong>
                  <span className="subvalue">{KIND_LABELS[row.kind] || row.kind}</span>
                  <StateBadge state={row.current_state} /></td>
                <td>{value(row.app_user_name || row.app_status, row.app_user_email)}</td>
                <td>{jamfAssignment(row.jamf_present, row.jamf_user_name, row.jamf_user_email)}</td>
                <td>{row.city || row.country
                  ? <>{row.city || 'No city'}<span className="subvalue">{row.country || 'No country'}</span></>
                  : <span className="muted">Not available</span>}</td>
                <td>{displayTime(row.last_checked_at)}</td>
                <td className="row-action"><button className="sm" onClick={() => { setError(''); setSelectedId(row.id) }}>Review</button></td>
              </tr>)}
        </ReviewTable>
      </> : <ManagerSummary summary={summary} />}</>}

      {selectedId && <NotificationModal
        detail={detail}
        closeReason={closeReason}
        setCloseReason={setCloseReason}
        busy={busy}
        error={error}
        onClose={() => { setSelectedId(null); setCloseReason(''); setError('') }}
        onCloseNotification={closeNotification}
        onOpenAsset={(id) => { setSelectedId(null); onOpenAsset(id) }}
      />}
    </div>
  )
}

function JamfImportPreview({ preview, importing, onCancel, onConfirm }) {
  const willApply = preview.applyCount ?? preview.newCount
  return (
    <section className="jamf-import-preview">
      <div className="jamf-import-title">
        <div>
          <h2>Import Jamf-only Macs</h2>
          <p>Assignment details come from the latest Jamf sync. Location remains blank.</p>
        </div>
      </div>
      <p className="import-counts">
        <span className="pill-ok">{preview.assignCount} assigned</span>
        <span>{preview.stockCount} in stock</span>
        {preview.missingLocationCount > 0 && <span className="pill-warn">· {preview.missingLocationCount} without location</span>}
        {preview.errorCount > 0 && <span className="pill-bad">· {preview.errorCount} with problems (skipped)</span>}
      </p>
      <div className="jamf-import-table">
        <table>
          <thead><tr><th>Serial</th><th>Type</th><th>Management</th><th>Model</th><th>Location</th><th>Assign to</th><th>Date</th><th>Action</th></tr></thead>
          <tbody>
            {preview.rows.slice(0, 200).map((row) => <tr key={row.serial}>
              <td className="mono">{row.serial}</td>
              <td>{row.type}</td>
              <td>{row.management_system || 'None'}</td>
              <td>{row.make_model || <span className="muted">—</span>}</td>
              <td>{row.city || row.country
                ? <>{row.city || <span className="muted">—</span>}
                  {row.country && <div className="subvalue">{row.country}</div>}</>
                : <span className="muted">—</span>}</td>
              <td>{row.assignee || <span className="muted">—</span>}
                {row.email && <div className="subvalue">{row.email}</div>}</td>
              <td>{row.date || <span className="muted">—</span>}</td>
              <td>{row.mode === 'assign-new'
                ? <span className="pill-ok">create &amp; assign</span>
                : row.mode === 'stock-new' ? <span className="pill-ok">add in stock</span>
                : <span className="pill-bad">{row.problems.join(', ')}</span>}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
      {preview.rows.length > 200 && <p className="preview-limit">Showing first 200 of {preview.rows.length}.</p>}
      <div className="import-actions">
        <button disabled={importing} onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={importing || willApply === 0} onClick={onConfirm}>
          {importing ? 'Importing...' : `Apply ${willApply} row${willApply === 1 ? '' : 's'}`}
        </button>
      </div>
    </section>
  )
}

function NotificationModal({
  detail, closeReason, setCloseReason, busy, error,
  onClose, onCloseNotification, onOpenAsset
}) {
  if (!detail) return <Modal title="Review notification" onClose={onClose}><p className="muted">Loading...</p></Modal>
  const item = detail.notification
  return (
    <Modal title={item.title} subtitle={`Serial ${item.serial}`} onClose={onClose}>
      <NotificationDetails provider="Jamf" state={item.current_state} description={item.detail}
        assetName={item.app_user_name || item.app_status} assetEmail={item.app_user_email}
        present={item.jamf_present !== 0} name={item.jamf_user_name} email={item.jamf_user_email}
        city={item.city} country={item.country} firstSeen={item.first_seen_at} lastChecked={item.last_checked_at}>
        {detail.change && <><dt>Changed by</dt><dd>{detail.change.changed_by}</dd>
          <dt>Change reason</dt><dd>{detail.change.reason}</dd></>}
      </NotificationDetails>

      {item.status === 'Open' ? <>
        <div className="field close-reason"><label>Reason for closing *</label>
          <textarea rows={3} value={closeReason} onChange={(e) => setCloseReason(e.target.value)}
            placeholder="Record what was checked or why this is an accepted exception." /></div>
        {error && <div className="err">{error}</div>}
        <div className="modal-actions split-actions">
          <span>{item.asset_id && <button onClick={() => onOpenAsset(item.asset_id)}>Open asset</button>}</span>
          <span><button onClick={onClose}>Cancel</button>
            <button className="primary" disabled={busy || !closeReason.trim()} onClick={onCloseNotification}>Close notification</button></span>
        </div>
      </> : <div className="closed-record">
        Closed by <strong>{item.closed_by}</strong> on {displayTime(item.closed_at)}
        <span>{item.close_reason}</span>
      </div>}
    </Modal>
  )
}

function ManagerSummary({ summary }) {
  return (
    <div>
      <div className="summary-meta">
        <div><span>Delivery</span><strong>{summary.delivery}</strong></div>
        <div><span>Inventory basis</span><strong>{displayTime(summary.latestSync?.completed_at)}</strong></div>
        <div><span>Outstanding actions</span><strong>{summary.rows.length}</strong></div>
      </div>
      <div className="table-frame">
        <table className="manager-table">
          <thead><tr>
            <th>Device</th><th>AssetFlow change</th><th>Latest Jamf result</th>
            <th>Manager action</th><th>Location</th><th>Engineer</th>
          </tr></thead>
          <tbody>{summary.rows.map((row) => <tr key={row.id}>
            <td><span className="mono strong">{row.serial}</span><span className="subvalue">{row.make_model || 'Mac'}</span></td>
            <td>{row.action === 'REMOVE' ? 'Returned to stock' : value(row.app_user_name, row.app_user_email)}</td>
            <td>{jamfAssignment(row.jamf_present, row.jamf_user_name, row.jamf_user_email)}</td>
            <td><strong>{row.required_action}</strong><span className="subvalue">{row.reason}</span></td>
            <td>{[row.city, row.country].filter(Boolean).join(', ') || 'Not available'}</td>
            <td>{row.changed_by}<span className="subvalue">{displayTime(row.changed_at)}</span></td>
          </tr>)}</tbody>
        </table>
        {summary.rows.length === 0 && <div className="empty">No outstanding Jamf actions for the manager.</div>}
      </div>
    </div>
  )
}
