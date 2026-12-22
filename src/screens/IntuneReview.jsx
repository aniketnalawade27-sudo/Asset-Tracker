import React, { useEffect, useState } from 'react'
import { api } from '../api.js'

import { Modal, useToast } from '../components.jsx'
import { ReviewHeader, ReviewTabs, ReviewTable, StateBadge, NotificationDetails, displayTime, value } from './ReviewLayout.jsx'

const reviewState = row => row.issue === 'Intune only' ? 'Review required' : 'Action required'
const issues = {
  'Intune only': ['Add device', 'This device is in the latest Intune inventory but not in AssetFlow. Review its details before adding it.'],
  'Assigned user does not match': ['Assignment mismatch', 'Compare the current AssetFlow assignment with the user reported by Intune.'],
  'Assigned device missing from Intune': ['Missing from Intune', 'This assigned device was not found in the latest Intune inventory.'],
  'No assignee, but present in Intune': ['No assignee', 'Intune reports this device without an assigned user.'],
  'Intune assignment conflicts with In Stock': ['Stock conflict', 'AssetFlow shows this device in stock, but Intune reports an assignment.'],
  'Management system differs': ['Management source', 'This device is in Intune but has a different management system in AssetFlow.'],
  'Duplicate serial in Intune': ['Duplicate serial', 'More than one Intune record has this serial number.'],
  'Wrong serial number': ['Wrong serial number', 'The reported serial number is a placeholder. Verify the device serial number.']
}
const intuneValue = row => row.present === false || row.issue === 'Assigned device missing from Intune'
  ? 'Not in Intune' : row.name || row.email ? value(row.name, row.email) : 'No assignee, but present in Intune'

const PAGE = 50
const draft = r => ({ ...r, type: 'Windows Laptop', city: '', country: '', status: r.name.trim() || r.email.trim() ? 'Assigned' : 'In stock', selected: false })
function missingFields(row) {
  const fields = []
  if (!row.status) fields.push('Status')
  if (row.status === 'Assigned' && !row.name.trim() && !row.email.trim()) fields.push('User name or email')
  return fields
}

export default function IntuneReview({ meta, onOpen, onChanged, onReviewOnly }) {
  const [state, setState] = useState(null)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const toast = useToast()
  const [tab, setTab] = useState('review')
  const [detail, setDetail] = useState(null)
  const [closeReason, setCloseReason] = useState('')
  const [detailError, setDetailError] = useState('')
  const [status, setStatus] = useState('Open')
  function showDetail(row) { setDetail(row); setCloseReason(''); setDetailError('') }
  async function closeNotification() {
    setBusy(true); setDetailError('')
    try {
      setState(await api.closeIntuneNotification({ id: detail.id, reason: closeReason }))
      showDetail(null); toast('Notification closed')
    } catch (e) { setDetailError(e.message) }
    finally { setBusy(false) }
  }
  const [filters, setFilters] = useState({})
  const [bulk, setBulk] = useState({ type: '', city: '', country: '' })
  useEffect(() => {
    let mounted = true
    api.intuneReview().then(value => mounted && setState(value)).catch(e => mounted && setMessage(e.message))
    return () => { mounted = false }
  }, [])
  function resetView() { setPage(0); setSearch('') }
  function openPreview() {
    const rows = state.importable.map(draft)
    setPreview(rows); resetView(); setBulk({ type: '', city: '', country: '' }); setMessage('')
  }
  function openRow(row) {
    if (row.asset) onOpen(row.asset.id)
    else if (row.issue === 'Intune only') onReviewOnly(row, state.revision)
  }
  async function run(sync) {
    setBusy(true); setMessage('')
    try {
      if (sync) { setState(await api.syncIntune()); toast('Intune sync completed') }
      else {
        const result = await api.importIntune({ revision: state.revision, rows: preview.filter(r => r.selected) })
        setPreview(null); onChanged()
        toast(result.created + ' devices imported.')
        setState(await api.intuneReview())
      }
      resetView()
    } catch (e) {
      setMessage(e.message)
      if (sync) await api.intuneReview().then(setState).catch(() => {})
    }
    finally { setBusy(false) }
  }
  const queue = state?.rows || []
  const closed = state?.closed || []
  const visibleQueue = status === 'Closed' ? closed : status === 'All'
    ? [...queue, ...closed].sort((a,b) => a.serial.localeCompare(b.serial) || b.id - a.id) : queue
  const actions = queue.filter(r => reviewState(r) === 'Action required')
  const dimensions = {
    state: { label: 'All states', aria: 'Notification state', options: ['Action required', 'Review required'], get: reviewState },
    issue: { label: 'All issues', aria: 'Issue type', options: Object.values(issues).map(([label]) => label), get: r => issues[r.issue]?.[0] || r.issue },
    country: { label: 'All countries', aria: 'Country', get: r => r.asset?.country },
    city: { label: 'All cities', aria: 'City', get: r => r.asset?.city }
  }
  const searchTerm = search.trim().toLowerCase()
  const filtered = (preview || visibleQueue).filter(r => preview || Object.entries(dimensions).every(([k,d]) => !filters[k] || filters[k] === d.get(r)))
  const rows = filtered.filter(r => [r.serial,r.name,r.email,r.issue,r.asset?.assignee,r.asset?.assignee_email,r.asset?.city,r.asset?.country].some(v => v?.toLowerCase().includes(searchTerm)))
  const previewPage = preview ? rows.slice(page * PAGE, (page + 1) * PAGE) : []
  const selected = preview?.filter(r => r.selected) || []
  const incomplete = selected.filter(r => missingFields(r).length)
  const missingCounts = new Map()
  for (const row of incomplete) {
    for (const field of missingFields(row)) missingCounts.set(field, (missingCounts.get(field) || 0) + 1)
  }
  function reviewIncomplete() {
    setSearch('')
    const index = preview.indexOf(incomplete[0])
    setPage(Math.floor(index / PAGE))
    requestAnimationFrame(() => document.getElementById('intune-missing-' + incomplete[0].serial)?.focus())
  }
  const matchingSelected = preview ? rows.filter(r => r.selected).length : 0
  const selectLabel = 'Select all ' + rows.length + ' matching devices across all pages'
  function selectMatching(checked) {
    const serials = new Set(rows.map(r => r.serial))
    setPreview(list => list.map(r => serials.has(r.serial) ? { ...r, selected: checked } : r))
  }
  function edit(serial, changes) { setPreview(list => list.map(r => r.serial === serial ? { ...r, ...changes } : r)) }
  const input = (r, field, label) => <input aria-label={label + ' ' + r.serial} placeholder={label} value={r[field]} onChange={e => edit(r.serial,{ [field]: e.target.value })}/>
  const options = values => <><option value="">Choose...</option>{values.map(x => <option key={x}>{x}</option>)}</>
  const searchBox = <input className="grow" aria-label="Search serial or user" placeholder="Search serial or user" value={search}
    onChange={e => { setSearch(e.target.value); setPage(0) }}/>
  const pager = preview && rows.length > PAGE && <div className="pager"><span>Page {page+1} of {Math.ceil(rows.length/PAGE)}</span>
    <div className="pager-controls"><button disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>
    <button disabled={(page+1)*PAGE>=rows.length} onClick={()=>setPage(page+1)}>Next</button></div></div>
  async function cancelPreview() {
    setPreview(null); resetView()
    try { setState(await api.intuneReview()) } catch(e) { setMessage(e.message) }
  }
  return <section className={!preview && tab === 'review' ? 'review-queue' : undefined}>
    <ReviewHeader provider="Intune" synced={state?.synced} health={state?.health}
      connection={state?.health?.outcome === 'Failed' ? 'Last sync failed' : state?.health?.overdue ? 'Inventory overdue' : state?.synced ? 'Last sync successful' : 'Awaiting sync'}
      schedule={state?.schedule || '...'} count={state?.count ?? '...'} open={queue.length} action={actions.length}>
      <button disabled={busy || !state?.synced || !!preview} onClick={() => openPreview()}>Import Intune-only devices</button>
      <button className="primary" disabled={busy || !!preview} onClick={() => run(true)}>{busy && !preview ? 'Working...' : 'Sync Intune'}</button>
    </ReviewHeader>
    {message && <div className="inline-alert" role="alert">{message}</div>}
    {!!state?.missingSerial && <p>{state.missingSerial} Windows records have no serial number and require review in Intune.</p>}
    {preview ? <section className="jamf-import-preview intune-preview">
      <div className="jamf-import-title"><div><h2>Import Intune-only devices</h2>
        <p>Assignment differences are flagged after import. Assignments use today’s import date.</p></div></div>
      <p className="import-counts"><span className="pill-ok">{preview.length} new devices</span>
        <span>{selected.length} selected</span><span className="pill-warn">{incomplete.length} selected need review</span></p>
      <div className="toolbar jamf-toolbar">{searchBox}</div>
      <div className="toolbar"><select aria-label="Bulk type" value={bulk.type} onChange={e => setBulk({...bulk,type:e.target.value})}><option value="">Bulk type</option>{meta.types.map(t => <option key={t}>{t}</option>)}</select>
      {['city','country'].map(k => <input key={k} aria-label={'Bulk '+k} placeholder={'Bulk '+k} value={bulk[k]} onChange={e => setBulk({...bulk,[k]:e.target.value})}/>)}
      <button disabled={!selected.length || !Object.values(bulk).some(Boolean)} onClick={() => setPreview(list => list.map(r => r.selected ? { ...r,...Object.fromEntries(Object.entries(bulk).filter(([,v]) => v)) } : r))}>Apply to selected</button></div>
      <div className="jamf-import-table"><table><thead><tr><th><input type="checkbox" aria-label={selectLabel} title={selectLabel}
        disabled={!rows.length} checked={rows.length > 0 && matchingSelected === rows.length}
        ref={el => { if (el) el.indeterminate = matchingSelected > 0 && matchingSelected < rows.length }}
        onChange={e => selectMatching(e.target.checked)}/></th>
        {['Serial','Type','Management','Model','Location','Assign to','Date','Action'].map(x=><th key={x}>{x}</th>)}</tr></thead>
        <tbody>{previewPage.map(r => <tr key={r.serial} tabIndex={-1} id={'intune-missing-' + r.serial}>
      <td><input type="checkbox" aria-label={'Select '+r.serial} checked={r.selected} onChange={e=>edit(r.serial,{selected:e.target.checked})}/></td>
      <td>{r.serial}{r.selected && missingFields(r).length > 0 && <small className="subvalue pill-warn">Needs {missingFields(r).join(', ')}</small>}</td><td><select aria-label={'Type '+r.serial} value={r.type} onChange={e=>edit(r.serial,{type:e.target.value})}>{options(meta.types)}</select></td>
      <td>Intune</td><td>{input(r,'make_model','Model')}</td>
      <td>{input(r,'city','City')}{input(r,'country','Country')}</td>
      <td>{input(r,'name','Assigned to')}{input(r,'email','Email')}</td>
      <td>{r.status === 'Assigned' && (r.name.trim() || r.email.trim()) ? meta.today : '-'}</td>
      <td><select aria-label={'Status '+r.serial} value={r.status} onChange={e=>edit(r.serial,{status:e.target.value})}><option>Assigned</option><option>In stock</option></select></td>
      </tr>)}</tbody></table>
        {!previewPage.length && <div className="empty">No matching devices to import.</div>}</div>
      {pager}
      <div id="intune-import-readiness" role="status">
        {!selected.length ? <p>Select at least one device to import.</p> : incomplete.length > 0 && <p>
          Missing fields in your selection: {Array.from(missingCounts, ([field, count]) => field + ' (' + count + ')').join(', ')}.
          {' '}<button className="sm" onClick={reviewIncomplete}>Go to first incomplete device</button>
        </p>}
      </div>
      <div className="import-actions"><button disabled={busy} onClick={cancelPreview}>Cancel</button>
      <button className="primary" aria-describedby="intune-import-readiness" disabled={busy || !selected.length} onClick={() => run(false)}>
        {busy ? 'Importing...' : 'Import selected (' + selected.length + ')'}</button></div>
    </section> : <>
      <ReviewTabs tab={tab} select={setTab} open={queue.length} summary={actions.length}/>
      {tab === 'review' ? <>
        <div className="toolbar jamf-toolbar">{searchBox}
          {Object.entries(dimensions).map(([key,d]) => <select key={key} aria-label={d.aria} value={filters[key] || ''}
            onChange={e=>{setFilters({...filters,[key]:e.target.value});setPage(0)}}>
            <option value="">{d.label}</option>{(d.options || [...new Set([...queue,...closed].map(d.get).filter(Boolean))].sort()).map(v=><option key={v}>{v}</option>)}
          </select>)}
          <select aria-label="Notification status" value={status} onChange={e=>setStatus(e.target.value)}>
            <option>Open</option><option>Closed</option><option>All</option>
          </select>
        </div>
        <ReviewTable provider="Intune" empty={!rows.length}>{rows.map(r=><tr key={r.id}>
          <td>{r.closedAt ? <button className="asset-serial-link mono strong" onClick={()=>showDetail(r)}>{r.serial}</button> : r.asset || r.issue==='Intune only' ? <button className="asset-serial-link mono strong" title={(r.asset ? 'Open asset ' : 'Review and add ') + r.serial} onClick={()=>openRow(r)}>{r.serial}</button>
            : <span className="mono strong">{r.serial}</span>}<span className="subvalue">{r.make_model || 'Windows device'}</span></td>
          <td><strong>{r.issue}</strong><span className="subvalue">{issues[r.issue]?.[0]}</span><StateBadge state={r.closedAt ? 'Closed' : reviewState(r)}/></td>
          <td>{value(r.asset?.assignee || r.asset?.status,r.asset?.assignee_email)}</td><td>{intuneValue(r)}</td>
          <td>{value(r.asset?.city || (r.asset?.country && 'No city'),r.asset?.country)}</td><td>{displayTime(r.lastChecked)}</td>
          <td className="row-action"><button className="sm" onClick={()=>showDetail(r)}>Review</button></td></tr>)}</ReviewTable>
      </> : <>
        <div className="summary-meta"><div><span>Delivery</span><strong>Not configured</strong></div>
          <div><span>Inventory basis</span><strong>{displayTime(state?.synced)}</strong></div><div><span>Outstanding actions</span><strong>{actions.length}</strong></div></div>
        <div className="table-frame"><table className="manager-table"><thead><tr><th>Device</th><th>AssetFlow assignment</th><th>Latest Intune result</th><th>Review item</th><th>Location</th></tr></thead>
          <tbody>{actions.map(r=><tr key={r.serial}><td><button className="asset-serial-link mono strong" onClick={()=>showDetail(r)}>{r.serial}</button></td>
          <td>{value(r.asset?.assignee || r.asset?.status,r.asset?.assignee_email)}</td><td>{intuneValue(r)}</td><td>{r.issue}</td><td>{[r.asset?.city,r.asset?.country].filter(Boolean).join(', ') || 'Not available'}</td></tr>)}</tbody></table>
          {!actions.length && <div className="empty">No outstanding Intune review items.</div>}</div>
      </>}
    </>}
    {detail && <Modal title={detail.issue} subtitle={'Serial ' + detail.serial} onClose={()=>setDetail(null)}>
      <NotificationDetails provider="Intune" state={detail.closedAt ? 'Closed' : reviewState(detail)} description={issues[detail.issue]?.[1]}
        assetName={detail.asset?.assignee || detail.asset?.status} assetEmail={detail.asset?.assignee_email}
        present={detail.present !== false && detail.issue !== 'Assigned device missing from Intune'}
        name={detail.name} email={detail.email} city={detail.asset?.city} country={detail.asset?.country} firstSeen={detail.firstSeen} lastChecked={detail.lastChecked}/>
      {detail.closedAt ? <div className="closed-record">Closed by <strong>{detail.closedBy}</strong> on {displayTime(detail.closedAt)}
        <span>{detail.closeReason}</span></div> : <>
      <label className="field close-reason">Reason for closing *
        <textarea rows={3} value={closeReason} onChange={e=>setCloseReason(e.target.value)}
          placeholder="Record what was checked or why this is an accepted exception." /></label>
      {detailError && <div className="err">{detailError}</div>}
      <div className="modal-actions split-actions"><span>{(detail.asset || detail.issue === 'Intune only') &&
        <button onClick={()=>openRow(detail)}>{detail.asset ? 'Open asset' : 'Review and add device'}</button>}</span>
        <span><button onClick={()=>setDetail(null)}>Cancel</button>
          <button className="primary" disabled={busy || !closeReason.trim()} onClick={closeNotification}>Close notification</button></span></div></>}
    </Modal>}
  </section>
}
