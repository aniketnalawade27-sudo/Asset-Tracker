'use strict'

const fs = require('fs')
const path = require('path')

const DEFAULT_BASE_URL = 'https://thehutgroup.jamfcloud.com'
const LOCAL_ENV_PATH = path.join(__dirname, '..', '.env')

function parseEnv(contents) {
  const values = {}
  for (const rawLine of String(contents || '').split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, '')
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match) continue
    let value = match[2].trim()
    if (value.length >= 2) {
      const quote = value[0]
      if ((quote === '"' || quote === "'") && value.at(-1) === quote) {
        value = value.slice(1, -1)
      }
    }
    values[match[1]] = value
  }
  return values
}

function loadLocalEnv(filePath = LOCAL_ENV_PATH, environment = process.env) {
  if (!fs.existsSync(filePath)) return false
  const values = parseEnv(fs.readFileSync(filePath, 'utf8'))
  for (const [name, value] of Object.entries(values)) {
    if (environment[name] == null) environment[name] = value
  }
  return true
}

loadLocalEnv()

function configuration() {
  const fixturePath = String(process.env.ASSETFLOW_JAMF_FIXTURE || '').trim()
  const baseUrl = String(process.env.JAMF_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  const clientId = String(process.env.JAMF_CLIENT_ID || '').trim()
  const clientSecret = String(process.env.JAMF_CLIENT_SECRET || '').trim()
  const missing = []
  if (!baseUrl) missing.push('Jamf server URL')
  if (!clientId) missing.push('Client ID')
  if (!clientSecret) missing.push('Client secret')

  if (fixturePath) {
    return {
      mode: 'Preview', ready: true, fixturePath: path.resolve(fixturePath),
      label: 'Preview data', missing: []
    }
  }

  return {
    mode: missing.length ? 'Unconfigured' : 'Live',
    ready: missing.length === 0,
    baseUrl,
    clientId,
    clientSecret,
    label: missing.length ? 'Credentials required' : 'Jamf connected',
    missing
  }
}

function apiUrl(baseUrl, pathname) {
  const base = new URL(baseUrl)
  if (base.protocol !== 'https:') throw new Error('Jamf server URL must use HTTPS.')
  return new URL(pathname, `${base.origin}/`).toString()
}

async function request(url, options = {}) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 20000)
  try {
    return await fetch(url, { ...options, redirect: 'error', signal: controller.signal })
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Jamf did not respond within 20 seconds.')
    throw new Error('Unable to reach the Jamf server over HTTPS.')
  } finally {
    clearTimeout(timeout)
  }
}

async function requestAccessToken(config = configuration()) {
  if (!config.ready || config.mode !== 'Live') {
    throw new Error(`Jamf connection is waiting for: ${config.missing.join(', ')}.`)
  }

  const response = await request(apiUrl(config.baseUrl, '/api/v1/oauth/token'), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret
    }).toString()
  })

  if (!response.ok) {
    if (response.status === 400 || response.status === 401) {
      throw new Error(`Jamf rejected the API client credentials (HTTP ${response.status}).`)
    }
    throw new Error(`Jamf token request failed (HTTP ${response.status}).`)
  }

  let payload
  try { payload = await response.json() } catch (_error) {
    throw new Error('Jamf returned an unreadable authentication response.')
  }
  if (!payload.access_token) throw new Error('Jamf authentication response did not include an access token.')
  return {
    accessToken: payload.access_token,
    expiresIn: Number(payload.expires_in) || null,
    tokenType: payload.token_type || 'Bearer',
    scopeCount: String(payload.scope || '').split(/\s+/).filter(Boolean).length
  }
}

async function probeComputerInventory(config, token) {
  const url = new URL(apiUrl(config.baseUrl, '/api/v1/computers-inventory'))
  for (const section of ['GENERAL', 'HARDWARE', 'USER_AND_LOCATION']) {
    url.searchParams.append('section', section)
  }
  url.searchParams.set('page', '0')
  url.searchParams.set('page-size', '1')
  url.searchParams.set('sort', 'general.name:asc')

  const response = await request(url.toString(), {
    headers: {
      Accept: 'application/json',
      Authorization: `${token.tokenType} ${token.accessToken}`
    }
  })
  if (!response.ok) {
    if (response.status === 401) throw new Error('Jamf access token was not accepted for inventory (HTTP 401).')
    if (response.status === 403) {
      throw new Error('Jamf authentication succeeded, but the API role cannot read computers (HTTP 403).')
    }
    throw new Error(`Jamf computer inventory check failed (HTTP ${response.status}).`)
  }

  let payload
  try { payload = await response.json() } catch (_error) {
    throw new Error('Jamf returned an unreadable computer inventory response.')
  }
  const results = Array.isArray(payload.results) ? payload.results : []
  const sample = results[0] || {}
  return {
    totalCount: Number(payload.totalCount) || results.length,
    sections: Object.keys(sample).sort(),
    hardwareFields: Object.keys(sample.hardware || {}).sort(),
    userAndLocationFields: Object.keys(sample.userAndLocation || {}).sort()
  }
}

async function validateLiveAccess() {
  const config = configuration()
  const token = await requestAccessToken(config)
  const inventory = await probeComputerInventory(config, token)
  return {
    baseUrl: config.baseUrl,
    authenticated: true,
    tokenExpiresInSeconds: token.expiresIn,
    grantedRoleCount: token.scopeCount,
    inventoryAccessible: true,
    ...inventory
  }
}

async function fetchInventory() {
  const config = configuration()
  if (config.mode === 'Preview') {
    if (!fs.existsSync(config.fixturePath)) {
      throw new Error(`Jamf preview data was not found at ${config.fixturePath}`)
    }
    const parsed = JSON.parse(fs.readFileSync(config.fixturePath, 'utf8'))
    const devices = Array.isArray(parsed) ? parsed : parsed.devices
    if (!Array.isArray(devices)) throw new Error('Jamf preview data must contain a devices array.')
    return { devices, source: 'Preview' }
  }

  if (!config.ready) {
    throw new Error(`Jamf connection is waiting for: ${config.missing.join(', ')}.`)
  }

  throw new Error('Jamf access is ready. Configure the city/country mapping before the first live inventory sync.')
}

module.exports = {
  DEFAULT_BASE_URL,
  LOCAL_ENV_PATH,
  parseEnv,
  loadLocalEnv,
  configuration,
  validateLiveAccess,
  fetchInventory
}
