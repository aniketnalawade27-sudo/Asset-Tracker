import React, { useState, useEffect, useCallback, useRef } from 'react'
import { api } from '../api.js'
import { Badge } from '../components.jsx'

const PAGE = 50

export default function Dashboard({ meta, rev, onOpen }) {
  const [search, setSearch] = useState('')
  // 'all' = active inventory (In stock + Assigned + In repair); otherwise a single status.
  const [filter, setFilter] = useState('all')
  const [type, setType] = useState('')
  const [managementSystem, setManagementSystem] = useState('')
  const [country, setCountry] = useState('')
  const [city, setCity] = useState('')
  const [page, setPage] = useState(0)
  const tablePane = useRef(null)
  const [data, setData] = useState({ rows: [], total: 0 })
  const [counts, setCounts] = useState(null)
  const [regions, setRegions] = useState({ countries: [], cities: [], models: [] })

  const load = useCallback(async () => {
    const query = {
      search, type, country, city, management_system: managementSystem,
      activeOnly: filter === 'all',
      status: filter === 'all' ? '' : filter,
      limit: PAGE, offset: page * PAGE
    }
    const [d, c, r] = await Promise.all([
      api.listAssets(query),
      api.counts({ search, type, country, city, management_system: managementSystem }),
      api.listFacets()
    ])
    setData(d); setCounts(c); setRegions(r)
  }, [search, filter, type, managementSystem, country, city, page])

  useEffect(() => { load() }, [load, rev])
  useEffect(() => { setPage(0) }, [search, filter, type, managementSystem, country, city])
  useEffect(() => {
    tablePane.current.scrollTop = 0
  }, [page, search, filter, type, managementSystem, country, city])

  const pick = (key) => setFilter((cur) => (cur === key && key !== 'all' ? 'all' : key))
  const pages = Math.max(1, Math.ceil(data.total / PAGE))
  const hasContextFilters = Boolean(search || type || managementSystem || country || city)

  const cards = [
    { key: 'all', label: 'All (active)', num: counts ? counts.active : '–' },
    ...meta.statuses.map((s) => ({ key: s, label: s, num: counts ? (counts.byStatus[s] || 0) : '–' }))
  ]

  return (
    <div className="inventory-dashboard">
      <div className="statgrid">
        {cards.map((c) => (
          <div key={c.key} className={'stat' + (filter === c.key ? ' active' : '')} onClick={() => pick(c.key)}>
            <div className="label">{c.label}</div>
            <div className="num">{c.num}</div>
          </div>
        ))}
      </div>

      <div className="toolbar">
        <input className="grow" placeholder="Search serial, assignee, model or location…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="w-type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {meta.types.map((t) => <option key={t}>{t}</option>)}
        </select>
        <select className="w-type" value={managementSystem} onChange={(e) => setManagementSystem(e.target.value)}>
          <option value="">All management</option>
          {meta.managementSystems.map((system) => <option key={system}>{system}</option>)}
        </select>
        <select className="w-type" value={country} onChange={(e) => setCountry(e.target.value)}>
          <option value="">All countries</option>
          <option value="__blank__">Blank only</option>
          {regions.countries.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select className="w-type" value={city} onChange={(e) => setCity(e.target.value)}>
          <option value="">All cities</option>
          {regions.cities.map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>

      <div className="card inventory-scroll" ref={tablePane} role="region" aria-label="Asset inventory" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th style={{ width: '18%' }}>Serial number</th>
              <th style={{ width: '10%' }}>Type</th>
              <th style={{ width: '19%' }}>Make / model</th>
              <th style={{ width: '12%' }}>City</th>
              <th style={{ width: '13%' }}>Country</th>
              <th style={{ width: '13%' }}>Status</th>
              <th style={{ width: '15%' }}>Assigned to</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((a) => (
              <tr key={a.id} className="click" onClick={() => onOpen(a.id)}>
                <td className="mono">{a.serial}</td>
                <td>{a.type}<span className="subvalue">{a.management_system || 'None'}</span></td>
                <td>{a.make_model || <span className="muted">—</span>}</td>
                <td>{a.city || <span className="muted">—</span>}</td>
                <td>{a.country || <span className="muted">—</span>}</td>
                <td><Badge status={a.status} /></td>
                <td>{a.assignee || a.assignee_email || <span className="muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.rows.length === 0 &&
          <div className="empty">
            {counts && counts.total === 0 && !hasContextFilters
              ? 'No assets yet. Go to “Onboard & import” to add your first one.'
              : 'No assets match these filters.'}
          </div>}
      </div>

      {data.total > PAGE &&
        <div className="pager">
          <span>{data.total.toLocaleString()} assets · page {page + 1} of {pages}</span>
          <span className="pager-controls">
            <button className="sm pager-button" title="First page" aria-label="First page"
              disabled={page === 0} onClick={() => setPage(0)}><span aria-hidden="true">⏮︎</span></button>
            <button className="sm pager-button" title="Previous page" aria-label="Previous page"
              disabled={page === 0} onClick={() => setPage((p) => p - 1)}><span aria-hidden="true">◀︎</span></button>
            <button className="sm pager-button" title="Next page" aria-label="Next page"
              disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}><span aria-hidden="true">▶︎</span></button>
            <button className="sm pager-button" title="Last page" aria-label="Last page"
              disabled={page + 1 >= pages} onClick={() => setPage(pages - 1)}><span aria-hidden="true">⏭︎</span></button>
          </span>
        </div>}
    </div>
  )
}
