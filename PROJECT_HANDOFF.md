# AssetFlow Project Handoff

Updated: 2026-07-14

This file is the starting point for any organization-approved coding assistant.
Read it before inspecting or changing the application.

## Start Here

There are two intentionally separate versions of AssetFlow:

1. Original/base version: work in `/Users/aniketnalawade/Asset Tracking App`
   on branch `main`.
2. Jamf-integrated test version: work in
   `/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf` on branch
   `feature/jamf-integration`.

Do not copy Jamf changes into the base version unless the user explicitly asks
to merge the versions. Do not combine their databases.

## Security Rules

- This repository and its databases contain organization inventory information.
- Do not upload the repository, databases, logs, or user data to a personal AI account.
- Never print, display, log, copy, or commit Jamf credentials.
- The Jamf development worktree contains an ignored `.env` file with local credentials.
  Code may load it for approved local tests, but do not open or reproduce its values.
- Keep Jamf access read-only. AssetFlow must never assign, remove, or edit devices in Jamf.
- Do not commit databases, `.env`, build output, logs, or protected test data.

## Project Locations

Stable AssetFlow 1.0 project and Git repository:

`/Users/aniketnalawade/Asset Tracking App`

Stable branch:

`main`

Jamf development worktree:

`/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf`

Jamf development branch:

`feature/jamf-integration`

Jamf organization URL (not a secret):

`https://thehutgroup.jamfcloud.com`

## Version Separation

- Keep the stable business application on `main` usable and free of Jamf features.
- Continue Jamf feature work only in `.worktrees/jamf` on
  `feature/jamf-integration`.
- Read both `README.md` and this file before changing code.
- Inspect `git status`, `git log`, and existing patterns before editing.
- Never reset or discard unrecognized local changes.

Current reference commits at the time of this handoff:

- Stable infrastructure: `f7747dc` (`fix: keep local web service available`)
- Stable 1.0 baseline: `a3a9463`, tagged `v1.0.0`
- Jamf branch: `442c339` (`fix: isolate Jamf web runtime profile`)

Use `git log --oneline --decorate -15` for newer work.

## Running Versions

Stable web application:

`http://127.0.0.1:4173/`

- It is supervised by the macOS user LaunchAgent:
  `~/Library/LaunchAgents/com.thgingenuity.assetflow.web.plist`
- It starts at login and restarts automatically if its process stops.
- It can also be opened with:
  `/Users/aniketnalawade/Asset Tracking App/release/AssetFlow Web.app`

Jamf test web application:

`http://127.0.0.1:4175/`

Start or restart it from the Jamf worktree with:

```bash
./scripts/start-jamf-live.sh
```

The two web servers use isolated Electron runtime profiles and can run together.

Stable Apple Silicon desktop app:

`/Users/aniketnalawade/Asset Tracking App/release/mac-arm64/AssetFlow.app`

Stable Apple Silicon installer:

`/Users/aniketnalawade/Asset Tracking App/release/AssetFlow-1.0.0-mac-arm64.dmg`

## Database Separation

Stable desktop and stable web database:

`/Users/aniketnalawade/Library/Application Support/asset-tracker/asset-tracker.db`

Protected Jamf test database copy:

`/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf/.dev-data/live-current/asset-tracker.db`

At handoff verification:

- Stable database: 171 assets
- Jamf test copy: 1,242 assets
- Jamf test copy: 1,071 active assets with blank country

The databases are intentionally separate. Changes in one do not appear in the
other. Do not replace or merge them without explicit user approval and a backup.

## Build And Test Commands

Run stable checks from `/Users/aniketnalawade/Asset Tracking App`:

```bash
npm run build
npx electron scripts/smoke.js
```

Run Jamf checks from `/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf`:

```bash
npm run build
npx electron scripts/smoke.js
npx electron scripts/jamf-smoke.js
git diff --check
```

Run tests before committing. Keep the Jamf live server stopped while running
Electron smoke tests if Electron reports a process conflict, then restart it.

## Implemented Stable Features

- Asset inventory with status, type, model, city, country, management source,
  assignment, assignment history, and audit trail.
- Required free-text reason for asset or assignment edits.
- Returning an assigned asset moves it to In stock while preserving history.
- Excel import for stock and already-assigned devices, including optional device
  details and additional serial numbers.
- THG Ingenuity branding and AssetFlow product name/icon.
- macOS Apple Silicon and Intel builds plus Windows builds.
- Stable desktop and web app share the stable database.
- Stable local web service starts automatically at login and is supervised.

## Implemented Jamf Features

- Read-only Jamf OAuth client credentials loaded from the ignored local `.env`.
- Live paginated inventory sync from Jamf Pro.
- Comparison uses serial number, current user name, and current user email.
- City and country remain owned by AssetFlow because this Jamf tenant does not
  provide them in the computer inventory records.
- Jamf review queue, city/country filters, manager summary, and audited closure.
- Assignment/removal verification based on the latest Jamf sync.
- AssetFlow edits never write to Jamf. They create review/manager workflow data.
- Resolved general notifications are automatically archived when not detected in
  the latest sync. They disappear from all notification views but remain audited.
- If the same issue returns, a fresh notification is created.
- Bulk preview/import of Jamf-only Macs using the same columns as the Assigned
  Devices Excel preview.
- Complete Jamf records are created and assigned; missing user name or email is
  skipped for review.
- Imported Macs are marked Laptop, Jamf-managed, and Assigned.
- Initial Jamf import does not create a manager change request because the
  assignment already exists in Jamf.
- Missing location does not block import. The import preview displays a warning.
- Dashboard Country filter includes `Blank only` for location cleanup.
- Dashboard pagination has first, previous, next, and last icon controls.

Important Jamf branch commits:

- `7a0842a` pre-credential review workflow
- `89cff07` organization Jamf URL
- `d3c20c0` secure local environment loading
- `d8f4732` live access validation
- `1252be7` read-only live inventory sync
- `c5390ec` protected comparison database workflow
- `31cc30f` bulk import of Jamf-only Macs
- `2d17423` automatic archival of resolved notifications
- `7238c7d` missing-location filter and warning
- `bd480ce`, `272be3f` dashboard pagination controls and alignment
- `442c339` isolated Jamf web runtime profile

## Confirmed Business Decisions

- Future engineers will authenticate through Okta, but Okta is not implemented.
- Every engineer may run Jamf sync and bulk import.
- A sync performed by one engineer updates shared application data for everyone
  after central hosting exists.
- Jamf integration remains read-only.
- No automatic asset assignment or removal is performed from comparison results.
- Compare only fields that exist in AssetFlow; assignment comparison is serial,
  user name, and user email.
- Country is shown in notifications from AssetFlow data; filter by city/country.
- Keep one open notification per issue.
- Notifications no longer detected are hidden automatically but audited.
- Manager notification email will be a daily summary; recipients/configuration
  will be decided later.
- Assignment date differences between Jamf and AssetFlow should be ignored during
  later syncs.
- All Jamf-only Macs may import normally without location, with a warning.
- Do not add role restrictions, import rollback, or automatic backups now.
- Central hosting and multi-user deployment will be designed later.

## Jamf Assignment Date Investigation

The current credentials can read the Classic Computer History `UserLocation`
subset. It was not integrated because one test Mac returned 1,267 repeated dated
entries over six months for the same identity. Determining a reliable first
assignment date would require a large per-device history request and ambiguous
interpretation. Current import behavior remains unchanged: it uses the import
date and notes that the original assignment date is unavailable.

Do not substitute enrollment date, last inventory date, or last login date as an
assignment date. The user approved using a reliable Jamf-recorded assignment date
if one becomes available, and leaving current behavior otherwise.

## Future Work Not Yet Implemented

- Organization-wide central server and central database.
- HTTPS and production deployment.
- Okta OIDC login and workspace authorization.
- Engineer identity from Okta in the audit trail.
- Manager daily summary email delivery and recipient settings.
- Windows/Intune integration.
- Production backup/restore and operational monitoring.
- Packaging a new Jamf-enabled desktop release after the workflow is approved.

## Instructions For The Next Coding Assistant

1. Confirm the user's newest request before changing code.
2. Work in the correct branch and directory.
3. Keep changes narrowly scoped and preserve existing user data.
4. Never expose secrets or PII in command output, logs, tests, documentation, or
   chat responses.
5. Use temporary databases for automated tests.
6. Use `.dev-data/live-current` only for explicitly approved local live checks.
7. Do not run bulk imports, live syncs, migrations, email delivery, or destructive
   operations without explaining the effect and obtaining user approval.
8. Build, run smoke tests, check the diff, and commit successful changes.
9. Keep the stable `main` version available while Jamf work continues separately.
