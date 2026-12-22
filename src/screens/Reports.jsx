import React, { useState, useEffect, useCallback } from 'react'
import { api } from '../api.js'
import { useToast } from '../components.jsx'

const EMPTY = { status: '', type: '', model: '', country: '', city: '' }

export default function Reports({ meta, rev }) {
  const toast = useToast()
  const [counts, setCounts] = useState(null)
  const [facets, setFacets] = useState({ countries: [], cities: [], models: [] })
  const [filters, setFilters] = useState(EMPTY)
  const [matchCount, setMatchCount] = useState(null)
  const [busy, setBusy] = useState('')
  const [activity, setActivity] = useState([])

  useEffect(() => {
    api.counts().then(setCounts)
    api.listFacets().then(setFacets)
    api.downloadActivity().then(setActivity).catch(e => toast(e.message))
  }, [rev])

  // Live count of assets matching the current filters.
  const refreshCount = useCallback(async () => {
    const d = await api.listAssets({ ...filters, limit: 1, offset: 0 })
    setMatchCount(d.total)
  }, [filters])
  useEffect(() => { refreshCount() }, [refreshCount, rev])

  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }))
  const activeFilters = Object.entries(filters).filter(([, v]) => v)
  const isFiltered = activeFilters.length > 0

  const run = async (key, fn, label) => {
    setBusy(key)
    try {
      const res = await fn()
      if (!res.canceled) {
        toast(res.count == null ? label + ' saved' : `${label} saved (${res.count} rows)`)
        setActivity(await api.downloadActivity())
      }
    } catch (e) { toast(e.message) }
    setBusy('')
  }

  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Reports</h3>
      <p className="muted" style={{ marginTop: 0 }}>On-demand Excel (.xlsx) downloads. You choose where to save each file.</p>

      {counts &&
        <div className="statgrid">
          <div className="stat" style={{ cursor: 'default' }}>
            <div className="label">All (active)</div><div className="num">{counts.active}</div>
          </div>
          {meta.statuses.map((s) => (
            <div key={s} className="stat" style={{ cursor: 'default' }}>
              <div className="label">{s}</div>
              <div className="num">{counts.byStatus[s] || 0}</div>
            </div>
          ))}
        </div>}

      <div className="card">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>Asset register — filtered export</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Pick any combination of filters and download just those assets. Leave everything blank to export the full register.
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 12 }}>
          <div><label>Status</label>
            <select value={filters.status} onChange={set('status')}>
              <option value="">All statuses</option>
              {meta.statuses.map((s) => <option key={s}>{s}</option>)}
            </select></div>
          <div><label>Type</label>
            <select value={filters.type} onChange={set('type')}>
              <option value="">All types</option>
              {meta.types.map((t) => <option key={t}>{t}</option>)}
            </select></div>
          <div><label>Make / model</label>
            <select value={filters.model} onChange={set('model')}>
              <option value="">All models</option>
              {facets.models.map((m) => <option key={m}>{m}</option>)}
            </select></div>
          <div><label>Country</label>
            <select value={filters.country} onChange={set('country')}>
              <option value="">All countries</option>
              {facets.countries.map((c) => <option key={c}>{c}</option>)}
            </select></div>
          <div><label>City</label>
            <select value={filters.city} onChange={set('city')}>
              <option value="">All cities</option>
              {facets.cities.map((c) => <option key={c}>{c}</option>)}
            </select></div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button className="primary" disabled={busy === 'reg' || matchCount === 0}
            onClick={() => run('reg', () => api.exportRegister(filters), 'Asset register')}>
            Download {matchCount != null ? matchCount.toLocaleString() : ''} asset{matchCount === 1 ? '' : 's'} (.xlsx)
          </button>
          {isFiltered && <button onClick={() => setFilters(EMPTY)}>Clear filters</button>}
          <span className="muted" style={{ fontSize: 12.5 }}>
            {matchCount != null
              ? `${matchCount.toLocaleString()} asset${matchCount === 1 ? '' : 's'} match${isFiltered ? ' these filters' : ' (everything)'}`
              : ''}
          </span>
        </div>
      </div>

      <div className="cols" style={{ marginTop: 18 }}>
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Full assignment history</h3>
          <p className="muted" style={{ marginTop: 0 }}>One row per assignment period, across every asset, ever recorded.</p>
          <button className="primary" disabled={busy === 'hist'}
            onClick={() => run('hist', () => api.exportHistory(), 'Assignment history')}>Download .xlsx</button>
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Back up database</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Save a complete copy of your data to a file (e.g. on OneDrive). This single file is your entire backup.
          </p>
          <button disabled={busy === 'bak'}
            onClick={() => run('bak', () => api.backup(), 'Backup')}>Back up now</button>
        </div>
      </div>

      <h3>Recent download activity</h3>
      <div className="table-frame"><table><thead><tr><th>Time (UTC)</th><th>Engineer</th><th>Download</th><th>Records</th></tr></thead>
        <tbody>{activity.map(a => <tr key={a.id}><td>{a.at}</td><td>{a.actor}</td><td>{a.kind}</td><td>{a.record_count}</td></tr>)}</tbody></table>
        {!activity.length && <div className="empty">No downloads recorded yet.</div>}</div>
      <p className="muted" style={{ fontSize: 12, marginTop: 14 }}>
        Database location: <span className="mono">{meta.dbPath}</span>
      </p>
    </div>
  )
}
