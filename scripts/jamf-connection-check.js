'use strict'

const { app } = require('electron')
const jamfClient = require('../electron/jamfClient')

app.whenReady().then(async () => {
  try {
    const result = await jamfClient.validateLiveAccess()
    console.log(JSON.stringify({
      server: result.baseUrl,
      authenticated: result.authenticated,
      tokenExpiresInSeconds: result.tokenExpiresInSeconds,
      grantedRoleCount: result.grantedRoleCount,
      inventoryAccessible: result.inventoryAccessible,
      computerCount: result.totalCount,
      availableSections: result.sections,
      hardwareFields: result.hardwareFields,
      userAndLocationFields: result.userAndLocationFields
    }, null, 2))
    app.exit(0)
  } catch (error) {
    console.error(error.message || String(error))
    app.exit(1)
  }
})
