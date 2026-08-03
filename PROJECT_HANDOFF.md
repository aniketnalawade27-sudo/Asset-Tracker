# AssetFlow Jamf Version Handoff

Updated: 2026-07-14

This file is the starting point for an organization-approved coding assistant
working on the Jamf-integrated AssetFlow test version.

## Start Here

Jamf development folder:

`/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf`

Git branch:

`feature/jamf-integration`

Original/base version, which must remain unchanged unless explicitly requested:

`/Users/aniketnalawade/Asset Tracking App`

Original/base branch:

`main`

Read this file and `README.md`, then inspect `git status` and recent commits
before changing anything. Never reset or discard changes that you did not make.

## Security Rules

- This project and its databases contain organization inventory information.
- Use only an organization-approved AI tool and approved local access.
- Do not upload the repository, databases, logs, or user data to a personal AI
  account or public service.
- The ignored `.env` file contains local Jamf credentials. Never open, print,
  log, reproduce, upload, or commit its values.
- Keep the Jamf integration strictly read-only. AssetFlow must never assign,
  remove, or edit devices in Jamf.
- Do not commit databases, `.env`, build output, logs, or test inventory data.
- Do not expose names, email addresses, serial numbers, or other PII in tests,
  documentation, screenshots, or chat responses.

Jamf organization URL, which is not a secret:

`https://thehutgroup.jamfcloud.com`

## Running The Jamf Test Version

Jamf test web address:

`http://127.0.0.1:4175/`

From this Jamf folder, start or restart it with:

```bash
./scripts/start-jamf-live.sh
```

It uses an isolated Electron runtime profile, so it can run at the same time as
the original web version at `http://127.0.0.1:4173/`.

## Protected Test Database

Jamf test database copy:

`/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf/.dev-data/live-current/asset-tracker.db`

Original/base database, for reference only:

`/Users/aniketnalawade/Library/Application Support/asset-tracker/asset-tracker.db`

The databases are intentionally separate. Never replace, merge, delete, or copy
one over the other without explicit user approval and a verified backup.

At the time of this handoff, the protected Jamf test database had 1,242 assets.
Counts may change through normal user activity, so verify current values rather
than treating this figure as permanent.

## Original-To-Jamf Recovery Merge

On 2026-08-03, changes made in the original app while the Jamf website was
unavailable were merged one way into the protected Jamf database. The merge
updated 18 existing assets, added or corrected their assignment history, and
copied their original audit entries. It did not replace the database or alter
Jamf sync runs, snapshots, notifications, or change requests.

The protected pre-merge backups are stored in the ignored directory:

`/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf/.dev-data/backups`

The recovery utility is `scripts/sync-base-to-jamf.js`. It requires an explicit
separation timestamp and defaults to preview mode. Do not apply it casually or
use it as continuous two-way synchronization. Stop the Jamf web service, review
the count-only preview, and obtain user approval before using `--apply`.

## Build And Test

Run checks from the Jamf development folder:

```bash
npm run build
npx electron scripts/smoke.js
npx electron scripts/jamf-smoke.js
git diff --check
```

Use temporary databases for automated tests. Use the protected live-copy
database only for an explicitly approved local live check.

If a fresh protected copy is genuinely needed, first explain that the command
will read the original database and create a separate test copy. The preparation
script refuses to overwrite an existing copy:

```bash
npx electron scripts/prepare-jamf-live-copy.js
```

## Implemented Jamf Workflow

- Secure local OAuth client-credential loading from the ignored `.env` file.
- Read-only, paginated inventory sync from Jamf Pro.
- Comparison by device serial number, assigned user name, and user email.
- AssetFlow remains the owner of city and country because those fields were not
  available in this Jamf tenant's computer inventory records.
- Shared Jamf review queue with city and country filters.
- Assignment and removal checks based on the latest completed Jamf sync.
- One open notification per active issue.
- Resolved issues are automatically archived when absent from the latest sync;
  they stay in the audit trail but are hidden from notification views.
- A recurring issue creates a new notification.
- Bulk preview and import for Macs that exist only in Jamf.
- Jamf-only import preview follows the Assigned Devices import format.
- Complete records are created and assigned; records missing a user name or
  email are skipped for review.
- Missing city/country does not block import and is shown as a warning.
- Imported devices are marked Laptop, Jamf-managed, and Assigned.
- Initial Jamf-only import does not create a manager change request because the
  assignment already exists in Jamf.
- The Dashboard Country filter includes `Blank only` for location cleanup.
- Dashboard pagination includes first, previous, next, and last controls.

Important commits:

- `7a0842a` pre-credential Jamf review workflow
- `d3c20c0` secure local environment loading
- `1252be7` read-only live Jamf inventory sync
- `c5390ec` protected database-copy workflow
- `31cc30f` Jamf-only Mac bulk import
- `2d17423` resolved-notification archival
- `7238c7d` missing-location warning and filter
- `272be3f` aligned pagination controls
- `442c339` isolated Jamf web runtime profile

Use `git log --oneline --decorate -15` to see newer work.

## Confirmed Business Decisions

- Every engineer may run Jamf sync and bulk import.
- Jamf access remains read-only.
- Never automatically assign or remove an AssetFlow device due to comparison.
- A sync run by one engineer should eventually update shared data for all
  engineers after central hosting is implemented.
- Show country in notifications using AssetFlow's saved location.
- Manager email will be one daily summary; recipients will be decided later.
- If an engineer assigns or removes a device in AssetFlow, compare it with the
  latest Jamf sync and include any outstanding difference in the manager summary.
- Ignore assignment-date differences between Jamf and AssetFlow during later
  syncs.
- Allow import with blank location, but warn the engineer.
- Do not add role restrictions, import rollback, or automatic backups yet.

## Assignment Date Investigation

Jamf's standard inventory response did not provide a reliable user-assignment
date. A Classic Computer History test returned many repeated UserLocation entries
for the same identity, making the first assignment ambiguous and expensive to
fetch across the full inventory. Therefore, Jamf-only import currently uses the
import date.

Do not substitute enrollment date, last inventory date, or last login date for
the assignment date. Later Jamf/App assignment-date differences must be ignored.

## Not Yet Implemented

- Central organization-wide hosting and a shared production database.
- HTTPS production deployment.
- Okta OIDC login and authorization.
- Audit identity taken from the logged-in Okta engineer.
- Actual manager daily-summary email delivery and recipient settings.
- Windows/Intune integration.
- Production backup, restore, monitoring, and operational ownership.
- A Jamf-enabled production desktop installer.

## Instructions For The Next Assistant

1. Ask which version the user wants changed before editing.
2. Explain technical questions in simple language; the user is not a developer.
3. Keep edits inside this Jamf worktree unless explicitly asked to change or
   merge the original version.
4. Preserve existing data and keep the stable original version available.
5. Never reveal or modify Jamf secrets and never add Jamf write operations.
6. Do not run live sync, bulk import, migration, email delivery, or destructive
   operations without first explaining the effect and getting approval.
7. Build, run focused tests, inspect the diff, and commit successful work.
