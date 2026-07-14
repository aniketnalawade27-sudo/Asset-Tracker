'use strict'

const fs = require('fs')
const path = require('path')

const DEFAULT_BASE_URL = 'https://thehutgroup.jamfcloud.com'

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

  throw new Error('Jamf credentials are present. Live API access must be validated before the first sync.')
}

module.exports = { DEFAULT_BASE_URL, configuration, fetchInventory }
