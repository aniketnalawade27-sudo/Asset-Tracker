'use strict'

const { app } = require('electron')
const jamfClient = require('../electron/jamfClient')

app.whenReady().then(async () => {
  try {
    const result = await jamfClient.fetchInventory()
    const devices = result.devices || []
    console.log(JSON.stringify({
      source: result.source,
      deviceCount: devices.length,
      rawRecordCount: result.rawDeviceCount ?? devices.length,
      duplicateSerialCount: result.duplicateSerialCount || 0,
      withSerial: devices.filter((device) => Boolean(device.serial)).length,
      withModel: devices.filter((device) => Boolean(device.model)).length,
      withUserName: devices.filter((device) => Boolean(device.userName)).length,
      withUserEmail: devices.filter((device) => Boolean(device.userEmail)).length,
      withJamfLocation: devices.filter((device) => Boolean(device.city || device.country)).length
    }, null, 2))
    app.exit(0)
  } catch (error) {
    console.error(error.message || String(error))
    app.exit(1)
  }
})
