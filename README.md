# AssetFlow

THG Ingenuity internal IT asset register for laptops, monitors and printers,
with assignment history, a full audit trail, and Excel import/export. Runs as a
desktop app on macOS and Windows (Phase 1) and can later be served as an
internal website (Phase 3). No cloud services, no licences, no running costs.

## Running it (development)

```sh
./run.sh
```

That's it — it installs dependencies on first run and opens the app. To run the
steps manually:

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm install --registry https://registry.npmmirror.com   # see "Environment notes"
npm run dev
```

## Building installers (Phase 2)

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm run dist:mac     # produces a .dmg in release/
npm run dist:win     # produces a Windows .exe installer (run on/for Windows)
```

## Running the browser demo site

```sh
npm run web
```

This builds the same React UI and serves it at `http://127.0.0.1:4173`. It uses
the same local SQLite database as the desktop app. Use
`ASSETFLOW_WEB_HOST=0.0.0.0 npm run web` only when you intentionally want other
devices on the network to try the demo from a browser.

### One-click web launcher on macOS

Double-click `release/AssetFlow Web.app` to open the browser version. The
launcher checks whether `http://127.0.0.1:4173` is already running; if not, it
starts the local AssetFlow web server first and then opens the browser. You can
drag this app to the Dock for quick access.

For this Mac, a user LaunchAgent is also installed at
`~/Library/LaunchAgents/com.thgingenuity.assetflow.web.plist`. macOS runs and
supervises the web server silently at login, restarting it if it stops, so the
browser link works without manually starting the server.

## Where your data lives

A single SQLite file in the macOS app-data folder. The current app keeps using
the original `asset-tracker.db` filename so existing data remains visible after
renaming the app to AssetFlow. The exact path is shown on the **Reports** screen.
Use **Reports → Back up now** to copy the whole database to a file (e.g. on
OneDrive) — that one file is your full backup.

## The five statuses

`In stock` · `Assigned` · `In repair` · `Lost/stolen` · `Retired`

- **Assign** is only possible from *In stock*; it opens an assignment-history row.
- **Edit** requires a reason for any change. On an assigned asset it can correct
  the current assignee, email and assignment date without creating a new
  assignment period.
- **Return** closes that row and moves the asset back to *In stock*.
- **Send to repair / Mark lost-stolen / Retire** each require a note.
- *Retired* assets are never deleted, and can't be re-assigned without first
  going back to *In stock*.

## Bulk imports

Use **Onboard & import → Bulk import from Excel**.

- **Stock (unassigned)** is for assets that are not yet assigned.
- **Assigned devices** is for existing allocation sheets with columns such as
  `User name`, `Mail ID`, `Serial number`, `Day when system is assigned`, and
  `Additional device serial number`. Optional asset-detail columns are also
  supported: `Type`, `Make / model`, `City`, `Country`, `Onboard date`,
  `Asset notes`, `Additional device type`, and `Additional device make / model`.
  The preview creates missing assets, updates asset details, assigns in-stock
  assets, skips rows already assigned to the same user, and marks other
  already-assigned assets as reassignments.

## Environment notes (this machine)

- Uses **Node 22 LTS** (`/opt/homebrew/opt/node@22`). Node 26 cannot compile the
  SQLite module.
- The corporate proxy blocks `registry.npmjs.org`, so installs use the
  `registry.npmmirror.com` mirror. Long term, ask IT to allowlist npm.

## Project layout

```
electron/        Main process: db.js (data + rules), excel.js, handlers.js (IPC)
src/             React UI: screens/ (Dashboard, AssetDetail, Onboard, Reports)
scripts/smoke.js Headless test of the data layer (run via Electron)
```
