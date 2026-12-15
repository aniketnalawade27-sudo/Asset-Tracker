'use strict'

const fs = require('fs')
const path = require('path')
const { parseEnv } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')

async function fetchWindows() {
  const file = process.env.ASSETFLOW_INTUNE_ENV || path.resolve(__dirname, '../../../intune/.env.intune-local')
  if (!fs.existsSync(file)) throw new Error('Local Intune settings file was not found.')
  if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077)) throw new Error('Restrict Intune settings to the file owner.')
  const config = parseEnv(fs.readFileSync(file, 'utf8'))
  const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
  if (!guid.test(config.INTUNE_TENANT_ID) || !guid.test(config.INTUNE_CLIENT_ID) || !config.INTUNE_CLIENT_SECRET) throw new Error('Check the local Intune credentials.')
  const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(45000) })
  const auth = await fetch('https://login.microsoftonline.com/' + config.INTUNE_TENANT_ID + '/oauth2/v2.0/token', {
    ...options(), method: 'POST', body: new URLSearchParams({
      client_id: config.INTUNE_CLIENT_ID, client_secret: config.INTUNE_CLIENT_SECRET,
      scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials'
    })
  })
  if (!auth.ok) throw new Error('Intune sign-in failed (HTTP ' + auth.status + ').')
  const { access_token: token } = await auth.json()
  if (!token) throw new Error('Intune sign-in returned no token.')
  const endpoint = new URL('https://graph.microsoft.com/v1.0/deviceManagement/managedDevices')
  endpoint.search = new URLSearchParams({
    $filter: "operatingSystem eq 'Windows'", $select: 'serialNumber,manufacturer,model,userDisplayName,emailAddress,operatingSystem',
    $top: '100'
  })
  const devices = []
  const seen = new Set()
  let next = endpoint.href
  while (next) {
    const url = new URL(next)
    if (url.origin !== endpoint.origin || seen.has(next)) throw new Error('Invalid Intune pagination response.')
    seen.add(next)
    let response
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetch(url, { ...options(), headers: { Authorization: 'Bearer ' + token } })
      if (response.status !== 429 || attempt === 2) break
      const seconds = Number(response.headers.get('retry-after') || 5)
      if (!Number.isFinite(seconds) || seconds > 60) break
      await delay(Math.max(1, seconds) * 1000)
    }
    if (!response.ok) throw new Error('Intune inventory read failed (HTTP ' + response.status + '). Try sync again later.')
    const page = await response.json()
    if (!Array.isArray(page.value)) throw new Error('Unexpected Intune inventory response.')
    devices.push(...page.value.filter(row => row.operatingSystem?.toLowerCase() === 'windows'))
    next = page['@odata.nextLink']
  }
  return devices
}

module.exports = { fetchWindows }
