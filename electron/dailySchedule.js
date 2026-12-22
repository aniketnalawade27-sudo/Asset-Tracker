'use strict'

const { randomUUID } = require('node:crypto')

const minute = 60_000
const hour = 9

const manualOnly = () => process.env.ASSETFLOW_JAMF_FIXTURE || process.env.ASSETFLOW_DISABLE_SCHEDULE === '1'
function scheduleLabel() {
  return manualOnly() ? 'Manual' : `Daily at ${hour}:00 AM (${Intl.DateTimeFormat().resolvedOptions().timeZone})`
}

function attempts(handle) {
  handle.exec(`CREATE TABLE IF NOT EXISTS provider_sync_health (
    provider TEXT PRIMARY KEY, run_id TEXT NOT NULL, started TEXT NOT NULL, outcome TEXT NOT NULL)`)
}

async function trackAttempt(handle, provider, work) {
  attempts(handle)
  const id = randomUUID()
  handle.prepare('INSERT OR REPLACE INTO provider_sync_health VALUES (?,?,?,?)')
    .run(provider, id, new Date().toISOString(), 'Started')
  const finish = handle.prepare('UPDATE provider_sync_health SET outcome=? WHERE provider=? AND run_id=?')
  try {
    await work()
    finish.run('Successful', provider, id)
  } catch (err) {
    finish.run('Failed', provider, id)
    throw err
  }
}

function syncHealth(handle, provider, lastSuccess, now = new Date()) {
  attempts(handle)
  const attempt = handle.prepare('SELECT started, outcome FROM provider_sync_health WHERE provider=?').get(provider)
  const health = { attempt: attempt?.started || null, outcome: attempt?.outcome || null }
  if (manualOnly()) return health
  const due = new Date(now)
  due.setHours(hour, 0, 0, 0)
  const next = new Date(due)
  if (now >= due) next.setDate(next.getDate() + 1)
  if (now - due < 30 * minute) due.setDate(due.getDate() - 1)
  const last = lastSuccess && new Date(lastSuccess.includes('T') ? lastSuccess : lastSuccess.replace(' ', 'T') + 'Z')
  const table = provider === 'Jamf' ? 'jamf_daily_schedule' : 'intune_daily_schedule'
  const exists = handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
  const retry = exists && handle.prepare(`SELECT retry_at FROM ${table} WHERE id=1 AND owner IS NULL`).get()?.retry_at
  return { ...health, overdue: last ? last < due : !!attempt, next: new Date(retry > +now && retry < +next ? retry : next).toISOString() }
}

function createScheduler(provider) {
  if (!['Intune', 'Jamf'].includes(provider)) throw new Error('Unrecognized sync provider.')
  const table = provider === 'Jamf' ? 'jamf_daily_schedule' : 'intune_daily_schedule'
  const sync = provider === 'Jamf'
    ? () => require('./jamf').runConfiguredSync('AssetFlow scheduler')
    : () => require('./intune').sync('AssetFlow scheduler')
  const handle = require('./db')._db()
  handle.exec(`CREATE TABLE IF NOT EXISTS ${table} (
    id INTEGER PRIMARY KEY CHECK(id=1), last_day TEXT, owner TEXT, retry_at INTEGER DEFAULT 0
  ); INSERT OR IGNORE INTO ${table} (id) VALUES (1)`)
  const claim = handle.prepare(`UPDATE ${table} SET owner=?, retry_at=?
    WHERE id=1 AND last_day IS NOT ? AND retry_at<=?`)
  const renew = handle.prepare(`UPDATE ${table} SET retry_at=? WHERE id=1 AND owner=?`)
  const finish = handle.prepare(`UPDATE ${table} SET last_day=?, owner=NULL, retry_at=0 WHERE id=1 AND owner=?`)
  const retry = handle.prepare(`UPDATE ${table} SET owner=NULL, retry_at=? WHERE id=1 AND owner=?`)
  let running = false
  return async function tick(now = new Date()) {
    if (running || now.getHours() < hour) return false
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-')
    const owner = randomUUID()
    // Desktop and web can share the same database. A crashed owner expires.
    if (!claim.run(owner, now.getTime() + 10 * minute, day, now.getTime()).changes) return false
    running = true
    const heartbeat = setInterval(() => renew.run(Date.now() + 10 * minute, owner), minute)
    try {
      await sync()
      finish.run(day, owner)
      return true
    } catch (error) {
      retry.run(Date.now() + 30 * minute, owner)
      throw error
    } finally {
      clearInterval(heartbeat)
      running = false
    }
  }
}

function start(app) {
  if (manualOnly()) return
  const checks = ['Intune', 'Jamf'].map(provider => {
    const tick = createScheduler(provider)
    return () => tick().catch(error => console.warn('Scheduled ' + provider + ' sync:', error.message))
  })
  const check = () => checks.forEach(run => run())
  const timer = setInterval(check, minute)
  timer.unref()
  const stop = () => clearInterval(timer)
  app?.once('before-quit', stop)
  check()
  return stop
}

module.exports = { createScheduler, start, scheduleLabel, trackAttempt, syncHealth }
