import React, { useEffect, useState } from 'react'
import { api } from '../api.js'

const PAGE = 50
const draft = r => ({ ...r, type: '', city: '', country: '', status: r.name && r.email ? 'Assigned' : '', selected: false })
const complete = r => r.type && (r.status === 'In stock' || (r.status === 'Assigned' && r.name.trim() && r.email.trim()))

export default function IntuneReview({ meta, onOpen, onChanged }) {
  const [state, setState] = useState(null)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [bulk, setBulk] = useState({ type: '', city: '', country: '' })
  useEffect(() => {
    let mounted = true
    api.intuneReview().then(value => mounted && setState(value)).catch(e => mounted && setMessage(e.message))
    return () => { mounted = false }
  }, [])
  function resetView() { setPage(0); setSearch('') }
  function openPreview(serial) {
    const rows = state.rows.filter(r => r.issue === 'Intune only').map(draft)
    setPreview(rows); resetView(); setBulk({ type: '', city: '', country: '' }); setMessage('')
    if (serial) { setSearch(serial); setPreview(rows.map(r => ({ ...r, selected: r.serial === serial }))) }
  }
  async function run(sync) {
    setBusy(true); setMessage('')
    try {
      if (sync) setState(await api.syncIntune())
      else {
        const result = await api.importIntune({ revision: state.revision, rows: preview.filter(r => r.selected) })
        setPreview(null); onChanged()
        setMessage(result.created + ' devices imported.')
        setState(await api.intuneReview())
      }
      resetView()
    } catch (e) { setMessage(e.message) }
    finally { setBusy(false) }
  }
  const rows = (preview || state?.rows || []).filter(r => [r.serial,r.name,r.email,r.issue,r.asset?.city,r.asset?.country].some(v => v?.toLowerCase().includes(search.trim().toLowerCase())))
  const visible = rows.slice(page * PAGE, (page + 1) * PAGE)
  const selected = preview?.filter(r => r.selected) || []
  function edit(serial, changes) { setPreview(list => list.map(r => r.serial === serial ? { ...r, ...changes } : r)) }
  const input = (r, field, label) => <input aria-label={label + ' ' + r.serial} value={r[field]} onChange={e => edit(r.serial,{ [field]: e.target.value })}/>
  const options = values => <><option value="">Choose...</option>{values.map(x => <option key={x}>{x}</option>)}</>
  return <section className="intune-review">
    <div className="page-heading jamf-heading"><div><h1>Intune Review</h1>
      <p>{state?.synced ? 'Last sync ' + new Date(state.synced).toLocaleString() + ' | ' + state.count + ' Windows records' : state ? 'No completed sync yet' : 'Loading...'}</p></div>
      <div className="actions"><button disabled={busy || !state?.synced || !!preview} onClick={() => openPreview()}>Import Intune-only devices</button>
        <button className="primary" disabled={busy || !!preview} onClick={() => run(true)}>{busy && !preview ? 'Syncing...' : 'Sync Intune'}</button></div></div>
    {message && <p role="status">{message}</p>}
    {!!state?.missingSerial && <p>{state.missingSerial} Windows records have no serial number and require review in Intune.</p>}
    <h2>{preview ? 'Import preview' : 'Review items'}</h2>
    <div className="toolbar"><input className="grow" aria-label="Search devices" placeholder="Search devices" value={search} onChange={e => { setSearch(e.target.value); setPage(0) }}/>
      {preview && <><button disabled={busy} onClick={async () => { setPreview(null); resetView(); try {setState(await api.intuneReview())} catch(e){setMessage(e.message)} }}>Cancel</button>
      <button className="primary" disabled={busy || !selected.length || selected.some(r => !complete(r))} onClick={() => run(false)}>Import selected ({selected.length})</button></>}</div>
    {preview && <><p>Choose a type and status for selected devices. Blank locations can be filled later. Assignments use today’s import date.</p>
      <div className="toolbar"><select aria-label="Bulk type" value={bulk.type} onChange={e => setBulk({...bulk,type:e.target.value})}><option value="">Bulk type</option>{meta.types.map(t => <option key={t}>{t}</option>)}</select>
      {['city','country'].map(k => <input key={k} aria-label={'Bulk '+k} placeholder={'Bulk '+k} value={bulk[k]} onChange={e => setBulk({...bulk,[k]:e.target.value})}/>)}
      <button disabled={!selected.length || !Object.values(bulk).some(Boolean)} onClick={() => setPreview(list => list.map(r => r.selected ? { ...r,...Object.fromEntries(Object.entries(bulk).filter(([,v]) => v)) } : r))}>Apply to selected</button></div></>}
    <div className="jamf-import-table"><table><thead><tr>{preview && <th><input type="checkbox" aria-label="Select visible page" checked={!!visible.length && visible.every(r=>r.selected)} onChange={e => {const ids = new Set(visible.map(r=>r.serial));setPreview(list=>list.map(r=>ids.has(r.serial)?{...r,selected:e.target.checked}:r))}}/></th>}
      {(preview ? ['Serial number','Type','Make / model','City','Country','Status','Assigned to','Email'] : ['Serial number','Issue','AssetFlow assignment','Intune assignment','City','Country']).map(x=><th key={x}>{x}</th>)}</tr></thead>
    <tbody>{visible.map(r => preview ? <tr key={r.serial}>
      <td><input type="checkbox" aria-label={'Select '+r.serial} checked={r.selected} onChange={e=>edit(r.serial,{selected:e.target.checked})}/></td>
      <td>{r.serial}</td><td><select aria-label={'Type '+r.serial} value={r.type} onChange={e=>edit(r.serial,{type:e.target.value})}>{options(meta.types)}</select></td>
      {['make_model','city','country'].map(k=><td key={k}>{input(r,k,k)}</td>)}
      <td><select aria-label={'Status '+r.serial} value={r.status} onChange={e=>edit(r.serial,{status:e.target.value})}>{options(['Assigned','In stock'])}</select></td>
      <td>{input(r,'name','Assigned to')}</td><td>{input(r,'email','Email')}</td></tr> : <tr key={r.serial}>
      <td>{r.asset || r.issue === 'Intune only' ? <button className="serial-link" onClick={()=>r.asset ? onOpen(r.asset.id) : openPreview(r.serial)}>{r.serial}</button> : r.serial}</td>
      <td>{r.issue}</td><td>{r.asset?.assignee || r.asset?.status || 'New device'}<br/>{r.asset?.assignee_email}</td>
      <td>{r.name || r.email ? <>{r.name}<br/>{r.email}</> : r.issue.includes('missing') ? 'Absent' : 'No assignee'}</td><td>{r.asset?.city}</td><td>{r.asset?.country}</td></tr>)}</tbody></table></div>
    {!visible.length && <p className="empty">{preview ? 'No matching devices to import.' : 'No matching review items.'}</p>}
    {rows.length > PAGE && <div className="toolbar"><button disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>Page {page+1} of {Math.ceil(rows.length/PAGE)}<button disabled={(page+1)*PAGE>=rows.length} onClick={()=>setPage(page+1)}>Next</button></div>}
  </section>
}
