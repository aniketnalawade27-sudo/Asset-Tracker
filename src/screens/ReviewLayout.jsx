import React from 'react'

export function value(primary, secondary) {
  if (!primary && !secondary) return <span className="muted">Not available</span>
  return <>{primary || <span className="muted">No user</span>}
    {secondary && <span className="subvalue">{secondary}</span>}</>
}

export function displayTime(timestamp) {
  if (!timestamp) return 'Not synced'
  const parsed = new Date(timestamp.includes('T') ? timestamp : timestamp.replace(' ', 'T') + 'Z')
  if (Number.isNaN(parsed.getTime())) return timestamp
  return parsed.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

export function StateBadge({ state }) {
  const className = state === 'Action required'
    ? 'sync-state action'
    : state === 'Awaiting sync'
        ? 'sync-state waiting'
        : 'sync-state quiet'
  return <span className={className}>{state}</span>
}

export function NotificationDetails({ provider, state, description, assetName, assetEmail, present,
  name, email, city, country, firstSeen, lastChecked, children }) {
  return <>
    <StateBadge state={state} />
    <p className="notification-detail">{description}</p>
    <div className="comparison-grid">
      <div><span>AssetFlow</span><strong>{assetName || 'Not available'}</strong><small>{assetEmail || 'No email'}</small></div>
      <div><span>{provider}</span><strong>{!present ? 'Not in ' + provider : name ||
        (email ? 'No assigned user' : 'No assignee, but present in ' + provider)}</strong>
        {present && (name || email) && <small>{email || 'No email'}</small>}</div>
    </div>
    <dl className="review-meta">
      <dt>Location</dt><dd>{[city, country].filter(Boolean).join(', ') || 'Not available'}</dd>
      <dt>First seen</dt><dd>{firstSeen ? displayTime(firstSeen) : 'Not recorded'}</dd>
      <dt>Last checked</dt><dd>{displayTime(lastChecked)}</dd>
      {children}
    </dl>
  </>
}

export function ReviewHeader({ provider, synced, health, connection, schedule, count, open, action, children }) {
  return <>
    <div className="page-heading jamf-heading">
      <div><h1>{provider} review</h1>
        <p>Last successful sync: {synced ? displayTime(synced) : 'None yet'}
          {health?.attempt && <> · Last attempt: {displayTime(health.attempt)} ({health.outcome})</>}</p></div>
      <div className="heading-actions">{children}</div>
    </div>
    <div className="integration-strip">
      <div><span>Connection</span><strong>{connection}</strong></div>
      <div><span>Schedule</span><strong>{schedule}</strong>
        {health?.next && <small>Next scheduled: {displayTime(health.next)}</small>}</div>
      <div><span>{provider} devices</span><strong>{count}</strong></div>
      <div><span>Open review</span><strong>{open}</strong></div>
      <div><span>Action required</span><strong className={action ? 'danger-text' : ''}>{action}</strong></div>
    </div>
    {(health?.outcome === 'Failed' || health?.overdue) && <div className="inline-alert" role="status">
      {health.outcome === 'Failed' ? 'Last ' + provider + ' sync failed.' : provider + ' inventory is overdue.'}
      {synced ? ' Displaying the last successful inventory.' : ' No successful inventory is available yet.'}
    </div>}
  </>
}

export function ReviewTabs({ tab, select, open, summary }) {
  return <div className="view-tabs" role="tablist" aria-label="Review views">
    {[['review', 'Review queue', open], ['summary', 'Manager summary', summary]].map(([key, label, count]) =>
      <button role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} key={key} onClick={() => select(key)}>
        {label} <span>{count}</span>
      </button>)}
  </div>
}

export function ReviewTable({ provider, children, empty }) {
  return <div className="table-frame review-scroll" role="region" aria-label={provider + ' notifications'} tabIndex={0}><table className="jamf-table">
    <thead><tr>{['Device', 'Review item', 'AssetFlow assignment', provider + ' assignment', 'Location', 'Last checked'].map(label =>
      <th key={label}>{label}</th>)}<th aria-label="Actions" /></tr></thead>
    <tbody>{children}</tbody>
  </table>{empty && <div className="empty">No notifications match these filters.</div>}</div>
}
