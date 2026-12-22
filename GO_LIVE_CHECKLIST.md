# AssetFlow: go-live checklist

**Decision: local rehearsal passed. Organisation-wide rollout is not yet signed off.**
Scope: integrated AssetFlow web app, two fictional engineers with identical access. No real credentials, live inventory, corporate tenant requests or production service restart were used. This supersedes the testing status, not the open production gates, in the earlier pre-launch review.

## Rehearsal evidence

| Result | Scenario | Evidence |
|---|---|---|
| Pass | Two engineers search for and open the same asset; both edit it. | Two separate browser sessions. The first save persisted; the second saw the conflict warning. After reload, an intentionally blocked save left the device untouched; retry saved the new city. |
| Pass | Assign, return and assign to a different person on the same day. | The device had two distinct assignment periods, with the first return date equal to the next start date. Sending it for repair and confirming return to stock worked. |
| Pass | Provider review and import. | Engineer A synced fixture Jamf inventory and B imported from that preview. B synced a conflicting Intune assignment; A closed it with a reason and B could see who closed it after another sync. Separate provider suites checked missing/partial assignments, failed syncs and notification behaviour. |
| Pass | Excel preview, interruption and partial failure. | Cancelling confirmation before transmission wrote nothing. Retry imported two valid serials and identified the failing serial; re-preview found both successful devices unchanged. Separate tests injected failures after a write and verified rollback of that device, history and audit. |
| Pass | Exports and identity. | Opened the downloaded register and assignment history and checked the fixture serial in both. Both browser sessions showed the Reports activity log. The activity suite verified two named device edits and six overlapping downloads (two of each kind, including backups), with actor, time and counts. |
| Pass | Backup during editing and recovery. | Restored both the desktop snapshot and web backup into separate test files. All tables and schema matched the expected committed snapshot; SQLite integrity and foreign-key checks passed. |

The two-window walkthrough used Electron Chromium on macOS. Provider, upload and download operations were exercised through the web service; not every operation was clicked through in a real end-user browser. A blocked request was tested, not every possible network failure. In particular, after a connection loss *after* submission, check the audit trail and re-preview before retrying an import.

Repeatable tests in `scripts/`: `rehearsal-smoke.js` (pass a fresh temporary Vite build directory), `smoke.js`, `jamf-smoke.js`, `intune-smoke.js`, `engineer-activity-smoke.js`, and `backup-smoke.js`. Run via `npx electron` from the integrated checkout. All six passed in this rehearsal.

## Gates before launch

| Done | Proposed owner | Required evidence |
|---|---|---|
| [ ] | Service owner / manager | Name the owner, support contact, incident lead, backup owner and credential-renewal owners. Approve the agreed single engineer role, including full export and backup access, and the retention policy. |
| [ ] | Identity team | Configure Okta in staging. Two real approved engineers have the same access and distinct audit identities; unassigned and signed-out users cannot read, edit or download. No fixture identity or local fallback in the shared service. |
| [ ] | Cloud team | Approve region, network access, cost and company URL. Provision separate staging and production, persistent storage, managed credentials, monitoring and one shared writable inventory. No dependence on a laptop or writable desktop copies. |
| [ ] | Integration owners | Verify approved read-only tenant permissions and credential rotation. Exercise manual and scheduled syncs; document time zone, missed-run alerts and recipient. Test manager email delivery if promised for launch; otherwise communicate that it is not enabled. |
| [ ] | Backup owner | Schedule off-host backups, set retention and approved access, agree maximum acceptable downtime/data loss, and restore one cloud backup into isolated staging. Compare records and measure restore time. |
| [ ] | Two location engineers | Repeat the pilot on **Windows Edge or Chrome** and a supported **Mac browser**, from two actual locations with Okta. Test shared edits, reasons, conflicts, handovers, review closure, Excel and backup downloads. Test disconnection after submission; verify the saved outcome before retrying. Record browser versions and pass/fail. |
| [ ] | Service owner | Review pilot findings and known limitations, including how engineers verify duplicate Jamf serials before approval. Record accepted risks, owner, date and a go/no-go decision. |

## Cutover and rollback

1. **Before switching:** announce the edit freeze. Stop writes and scheduled jobs on the source, take a final consistent backup, record its time/version and retain an untouched recovery copy. Name the engineer authorised to lift the freeze.
2. **Migrate and reconcile:** restore/migrate to the approved shared database. Compare serials, status/assignee, assignment periods and dates, audit and download activity, sync snapshots and open/closed notifications. Counts alone are not sufficient. Resolve any unexplained difference before proceeding.
3. **Enable the shared URL:** verify Okta, one approved test edit, its audit identity, a filtered export, its activity entry and backup health. Start just one production schedule. Make the old app read-only or remove it from operational use.
4. **Hold or roll back** for misattributed edits, unauthorised access, lost writes, unexplained reconciliation differences or failed recovery. Freeze new writes, pause jobs and preserve a snapshot of the failed environment. If production has accepted edits, reconcile/replay those and their audit records before reverting; never overwrite them with a pre-launch snapshot.
5. **After launch:** the named owner checks the first scheduled Jamf and Intune runs, alert delivery, off-host backup and first support tickets. Record results and tell engineers which URL and support contact to use.

**Sign-off:** service owner ___ · identity/cloud owner ___ · Mac pilot engineer ___ · Windows pilot engineer ___ · decision/date ___
