import React, { useState, useEffect, useCallback } from 'react'
import { api } from './api.js'
import { ToastProvider } from './components.jsx'
import Dashboard from './screens/Dashboard.jsx'
import AssetDetail from './screens/AssetDetail.jsx'
import Onboard from './screens/Onboard.jsx'
import Reports from './screens/Reports.jsx'
import JamfReview from './screens/JamfReview.jsx'
import { BRAND } from './branding.js'

export default function App() {
  const [meta, setMeta] = useState(null)
  const [view, setView] = useState('dashboard')
  const [selectedId, setSelectedId] = useState(null)
  // Bump this to force the dashboard/detail to refetch after a mutation.
  const [rev, setRev] = useState(0)
  const refresh = useCallback(() => setRev((r) => r + 1), [])

  useEffect(() => { api.meta().then(setMeta) }, [])

  const openAsset = (id) => { setSelectedId(id); setView('detail') }
  const go = (v) => { setView(v); if (v !== 'detail') setSelectedId(null) }

  if (!meta) return <div className="content"><p className="muted">Loading…</p></div>

  return (
    <ToastProvider>
      <div className="app">
        <div className="topbar">
          <div className="brand">
            <img className="brand-logo" src={BRAND.logoSrc} alt={`${BRAND.appName} logo`} />
            <span className="brand-divider" />
            <span className="brand-copy">
              <span className="app-name">{BRAND.appName}</span>
              <span className="company-name">{BRAND.tagline}</span>
            </span>
          </div>
          <div className="nav">
            <button className={view === 'dashboard' ? 'active' : ''} onClick={() => go('dashboard')}>Dashboard</button>
            <button className={view === 'onboard' ? 'active' : ''} onClick={() => go('onboard')}>Onboard &amp; import</button>
            <button className={view === 'reports' ? 'active' : ''} onClick={() => go('reports')}>Reports</button>
            <button className={view === 'jamf' ? 'active' : ''} onClick={() => go('jamf')}>Jamf review</button>
          </div>
        </div>
        <div className="content">
          <div className="maxw">
            {view === 'dashboard' &&
              <Dashboard meta={meta} rev={rev} onOpen={openAsset} />}
            {view === 'detail' && selectedId != null &&
              <AssetDetail meta={meta} id={selectedId} rev={rev}
                onBack={() => go('dashboard')} onChanged={refresh} />}
            {view === 'onboard' &&
              <Onboard meta={meta} onDone={() => { refresh(); go('dashboard') }} />}
            {view === 'reports' &&
              <Reports meta={meta} rev={rev} />}
            {view === 'jamf' &&
              <JamfReview rev={rev} onOpenAsset={openAsset} onChanged={refresh} />}
          </div>
        </div>
      </div>
    </ToastProvider>
  )
}
