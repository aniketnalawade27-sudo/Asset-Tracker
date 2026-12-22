import React, { useState, useEffect, useCallback } from 'react'
import { api } from './api.js'
import { ToastProvider } from './components.jsx'
import Dashboard from './screens/Dashboard.jsx'
import AssetDetail from './screens/AssetDetail.jsx'
import Onboard from './screens/Onboard.jsx'
import Reports from './screens/Reports.jsx'
import JamfReview from './screens/JamfReview.jsx'
import IntuneReview from './screens/IntuneReview.jsx'
import { BRAND } from './branding.js'

export default function App() {
  const [meta, setMeta] = useState(null)
  const [view, setView] = useState('dashboard')
  const [selectedId, setSelectedId] = useState(null)
  const [onboardPrefill, setOnboardPrefill] = useState(null)
  // Bump this to force the dashboard/detail to refetch after a mutation.
  const [rev, setRev] = useState(0)
  const refresh = useCallback(() => setRev((r) => r + 1), [])

  useEffect(() => { api.meta().then(setMeta) }, [])

  const openAsset = (id) => { setSelectedId(id); setView('detail') }
  const go = (v) => { setView(v); if (v !== 'detail') setSelectedId(null) }
  const reviewJamfOnlyAsset = (row) => {
    setOnboardPrefill({
      source: 'jamf-only', notification_id: row.id,
      serial: row.serial, type: row.type || 'MacBook', management_system: 'Jamf',
      make_model: row.make_model || '', city: row.city || '', country: row.country || '',
      onboard_date: meta.today, notes: '',
      assign_now: Boolean(row.jamf_user_name || row.jamf_user_email),
      assignee: row.jamf_user_name || '', assignee_email: row.jamf_user_email || '',
      assigned_date: '', assignment_notes: ''
    })
    setSelectedId(null)
    setView('onboard')
  }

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
            <button className={view === 'onboard' ? 'active' : ''} onClick={() => { setOnboardPrefill(null); go('onboard') }}>Onboard &amp; import</button>
            <button className={view === 'reports' ? 'active' : ''} onClick={() => go('reports')}>Reports</button>
            <button className={view === 'jamf' ? 'active' : ''} onClick={() => go('jamf')}>Jamf review</button>
            <button className={view === 'intune' ? 'active' : ''} onClick={() => go('intune')}>Intune Review</button>
          </div>
        </div>
        <div className="content">
          <div className="maxw">
            {view === 'intune' && <IntuneReview meta={meta} onOpen={openAsset} onChanged={refresh}
              onReviewOnly={(row, revision) => {
                setOnboardPrefill({
                  source: 'intune-only', revision, serial: row.serial, type: 'Windows Laptop',
                  management_system: 'Intune', make_model: row.make_model, onboard_date: '',
                  notes: 'Imported from Intune', status: row.name.trim() || row.email.trim() ? 'Assigned' : 'In stock',
                  assignee: row.name, assignee_email: row.email,
                  assigned_date: '', assignment_notes: ''
                })
                go('onboard')
              }} />}
            {view === 'dashboard' &&
              <Dashboard meta={meta} rev={rev} onOpen={openAsset} />}
            {view === 'detail' && selectedId != null &&
              <AssetDetail meta={meta} id={selectedId} rev={rev}
                onBack={() => go('dashboard')} onChanged={refresh} />}
            {view === 'onboard' &&
              <Onboard key={onboardPrefill?.source || 'manual'} meta={meta} initialAsset={onboardPrefill}
                onCancel={onboardPrefill ? () => { setOnboardPrefill(null); go(onboardPrefill.source === 'intune-only' ? 'intune' : 'jamf') } : null}
                onDone={(id) => {
                  refresh(); setOnboardPrefill(null)
                  if (id) openAsset(id); else go('dashboard')
                }} />}
            {view === 'reports' &&
              <Reports meta={meta} rev={rev} />}
            {view === 'jamf' &&
              <JamfReview rev={rev} onOpenAsset={openAsset}
                onReviewJamfOnlyAsset={reviewJamfOnlyAsset} onChanged={refresh} />}
          </div>
        </div>
      </div>
    </ToastProvider>
  )
}
