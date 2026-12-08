# NetHelper Platform — Roadmap & TODO

The single forward-looking backlog for NetHelper: features and improvements planned but not yet prioritized, plus the status of recently-shipped work.

- **Architecture & the multi-vendor phased plan** live in [`MULTI_VENDOR_ROADMAP.md`](MULTI_VENDOR_ROADMAP.md) (authoritative).
- **Workflow and conventions** live in [`../CONTRIBUTING.md`](../CONTRIBUTING.md).
- **Hardware facts** the code depends on live in [`hardware/`](hardware/). Superseded point-in-time docs were deleted on 2026-10-19; git history has them.

## 🧑‍🔧 Waiting on the maintainer

Hands-on checks that need real equipment, a real host, or a browser login, which development sessions can't do themselves. Each item names where its details live; tick it here and update that place when done. Add new ones here rather than only inside a feature's section. Items marked **First** were planned to gate 0.9.0; it shipped on 2026-11-10 with them still in progress (the maintainer's call), so they come before the rest. Their step-by-step runbook is a private checklist page kept by the maintainer.

- [ ] **First. 0.9.1 release click-through** (added 2026-12-02; gates stable 0.9.1, see "Releases"): what 0.9.1 added, as admin, operator and viewer, on desktop and at phone width, from the maintainer's private checklist page (it folds in the beta.4 sprint list below). Also restore an application backup into a fresh Compose stack (the "Application backup on a real Docker host" item below, restore half).
- [ ] **First. Browser click-through of the beta.4 sprint** (added 2026-10-23; covered by the 0.9.1 click-through above):
  - Device page: the Last Seen card keeps "Confirmed by <cloud> N minutes ago" current with the page left open (#46/#50); switching the History range quickly never shows the wrong window (#52).
  - Dashboard: the status cards follow a device going offline/online within seconds, without a full reload every 30 s (#51).
  - Settings → API Credentials: the credential test dialog lists the right devices (#51).
  - Devices page: Groups (create, rename, delete, "Show devices"), the table's Group bulk action and Group filter, and the automation builder's group pickers listing them (#26); Firmware Status button and its Recorded versions card, the header on a narrow window (#25).
  - Settings: Connection Test tab (operator/admin), Notifications tab (admin) (#25, item 2).
  - Icons on the device page buttons have their gap back (#27).
  - After the Vite 8 / vue-router 5 upgrade: sign-in redirect back to the page you asked for, admin-only pages, `/schedule` and `/settings/device-api-testing` redirects, the dev server's live reload.
- [ ] **App backup to a real SFTP server** (item 16 below, added 2026-11-11): tested against an in-process ssh2 SFTP server only. Point Settings → App Backup at a NAS or Linux host (OpenSSH `internal-sftp`), Save and test connection, Run now, and check the archive and its `.json` arrive and are byte-identical; then lower "Archives to keep" and check the remote is pruned, and try a private-key login.
- [x] **E2E workflow's first run** (`.github/workflows/e2e.yml`, added 2026-11-11; done 2026-11-12): passed on GitHub on the `v0.9.1-beta.2` push to master (2m14s).
- [ ] **Alert notifications, live** (item 2 below): a Test send to a real mailbox and to a Slack or Teams webhook; then unplug a ping-monitored device and check one message on open and one on resolve.
- [ ] **Upgrade commands on real hosts** (item 18 below, added 2026-11-11; needs two published releases that both have the command, so the release after the one that ships it): `./install.sh --upgrade` on a Docker host and `nethelper-admin upgrade` on bare metal; check the backup is taken, the old tree is kept as `<tree>.previous`, and the System Status Updates card and status bar marker show the newer release beforehand and clear afterwards. Also run `shellcheck deploy/upgrade-lib.sh` once (CI does; the dev host has no shellcheck).
- [ ] **First. `deploy/install.sh` on a real Docker host** ("Simpler install" below): a bridge install, a `--host-network` install, and a re-run as an upgrade; check that `docker compose exec -e NAME` passes the variable through. Optionally `nethelper-admin` on bare metal.
- [ ] **VLAN overlay on hardware** (item 3a below): the CX REST reads were captured on a 6300F on 2026-11-04 (`aos-cx-live/interfaces-vlans.json`) and Central's per-switch VLANs on the 2930F and 6300F. Still open: view `/map` with the VLAN overlay and check a few ports against `show vlan` / `show interface brief`; check the Mist EX's ports, and whether a Mist trunk port lists every allowed VLAN; remove a VLAN from a CX trunk's allowed list, refresh, and check that the link turns dashed with the right port named. Note: the overlay flags Lab-Core 4 ↔ Lab-Edge1 1/1/2 (untagged 110 vs 1); check that it is intended.
- [ ] **VXLAN overlay on hardware** (item 3a below): the reads and analysis ran live against Lab-Edge0/Edge1 (static VXLAN, VNI 110) on 2026-11-04, but the map UI has not been viewed. Pick Overlay → VXLAN on `/map` and check the tunnel, its panel, and the VNI picker (desktop and phone width). Then remove the `vtep-peer` on one side, refresh, and check that the tunnel turns amber "one side only". When EVPN gear (CX 6300+ with BGP EVPN) is available, capture `tunnel_endpoints` with `origin: evpn` and an L3 VNI.
- [x] **Live tab VLAN/description push on hardware** (item 3 below, done 2026-11-09): description, access VLAN, access → trunk, allowed-list-only and LAG VLAN changes made from Central all reached the Live tab within seconds (`docs/hardware/AOS_CX_NOTES.md`). Not tried: adding a port to a LAG (the automatic resubscribe).
- [ ] **First. Application backup on a real Docker host** (item 16 below, added 2026-11-04): build the backend image (it now installs `postgresql-client-17` from the PGDG apt repo) and check `pg_dump --version` in it; Run now from Settings → App Backup against the Compose `postgres:15`; then restore that archive into a fresh stack with `docker compose run --rm backend node scripts/app-restore.js`. Bare metal was tested on the dev host (pg_dump 15) only.
- [ ] **Meraki beyond the first organization** (added 2026-11-10; first contact done 2026-12-01 on a volunteer's organization, read-only, and merged to master as a preview the same day; shipped in `v0.9.1-beta.4`, 2026-12-02): what `docs/MERAKI.md` "Still open" lists needs other organizations: an MX appliance, a switch stack, configuration templates, `alerting` status, resolved alerts, client search by IP. A tester's captures (`probe-cloud.js`) arrive privately and are scrubbed against identifiers pulled from the raw capture before any become fixtures.
- [ ] **Junos SSH CLI fallback on hardware** (Phase 7 below): connection test, polls and a backup with NETCONF disabled.
- [ ] **Ping monitor under a real outage** (item 22 below, added 2026-11-13): open System Status → Ping monitor and check the last sweep, the chart and the device counts against the fleet. Then make a few hundred devices silent at once (watch a range of unused addresses, or pull an uplink) and check the card and the log show the sweep switching rules, sweeps stay under the interval, the devices that are up stay online, and the silent ones go offline after 3 sweeps.
- [x] **Watched devices on a real network** (item 21 below, added 2026-11-13; ✅ done 2026-11-29 before `v0.9.1-beta.3`: Discovery Watch, alerts per device and delay, a laptop moved between ports and to another switch and subnet, Network counts unchanged; fixes are in the beta.3 CHANGELOG): run a Discovery scan and **Watch** a few hosts together (a printer, a camera); watch a client from a switch's **Ports** tab and from **Where is…**; check its **Connected to** card against the switch. Unplug one with "Alert when offline" on and one with it off (History shows both; only the first alerts, after 5 minutes). Move a DHCP device to another address and check the watched address follows it after the next Port Identity read or scan (an `Address changed` entry in Activity). Check the Network counts on the Devices page and dashboard did not change.
- [x] **Port Identity on a Cisco IOS switch** (item 19 below, added 2026-11-12; ✅ done 2026-11-30 on the 3560E, together with its VLAN overlay, Discovery import, connection test, backups and polls; two VLAN-parser fixes from it, captures in `ios-live/`). `enable` from a privilege-1 login, CDP/LLDP-MED from a Cisco IP phone and a powered PoE port were checked the same day (one LLDP join fix). DHCP snooping bindings checked 2026-12-02. Still open on IOS: IOS-XE (`docs/hardware/IOS_NOTES.md`).
- [ ] **Port Identity settings and the new readers in the UI** (item 19 below, added 2026-11-12): Settings → Data collection: turn collection off (the Ports tab says so, Read now is gone), on with another interval, and **Delete collected devices** (sightings go, notes stay, the next read refills). PoE checked 2026-12-02 from the stored reads: Junos over NETCONF (the Mist AP, delivering) and AOS-S over SSH (a phone moved onto a 2930F, class 2, 4.2 W); still to see in the browser: the chip itself.
- [ ] **Port Identity on real data** (item 19 below, added 2026-11-12): over a few days, check the aging on the Ports tab: a quiet client goes unconfirmed and comes back, and a device moved by hand to another port shows as moved. (A pulled cable ending its sighting as link-down was seen on 2026-12-02.) As an operator, save, edit and clear a note and check its history; as a viewer, check the note opens read-only and **Read now** is hidden. Try **Where is…** with a MAC fragment, an IP prefix and a hostname.

---

> Context: NetHelper is now **multi-vendor** (Aruba/Juniper/Cisco) with a `cloud`/`direct` management model. Some items below were written in the earlier Aruba-Central-only era; where they still apply, read "Aruba Central" as "any cloud provider" and "central/direct" as "cloud/direct." Corrected inline where it matters.

---

## 🚀 Releases

**Status**: **`0.9.0` released 2026-11-10**, the first release without a pre-release suffix and the first to move the `latest` image tag. Before it, the 0.9 betas `v0.9.0-beta.1` (2026-10-20) to `v0.9.0-beta.8` (2026-11-04); the repository went public with `v0.9.0-beta.6` (2026-10-29). 0.9.0 shipped before the three **First** checks in "Waiting on the maintainer" were finished (the maintainer's decision, 2026-11-10): `deploy/install.sh` and the images on a real Docker host (under way), application backup and restore there, and the browser click-through. Problems they find ship as 0.9.x patch releases. Then the 0.9.1 betas: `v0.9.1-beta.1` (2026-11-11) to `v0.9.1-beta.5` (2026-12-04; quieter logs and the Port Identity fixes from the 2026-12-02 lab session).

**Next: stable `0.9.1`** (planned 2026-12-02). Feature freeze on `master` until the tag; 0.9.2 work (STP on every platform) stays on a branch. Gating: CI green, the consolidated `[Unreleased]` section in `CHANGELOG.md` (written for an install coming from 0.9.0, it becomes the release notes), and a browser click-through of what 0.9.1 added (the maintainer's private checklist page; first item in "Waiting on the maintainer"), plus a restore of an app backup into a fresh Compose stack. Deliberately not gating (maintainer's call, 2026-12-02: pre-1.0, few users): the upgrade commands on real hosts, `install.sh` host-network and re-run installs, a mass ping outage, Meraki beyond one organization, the VXLAN/EVPN UI, the Junos SSH fallback, SFTP to a real server. What each version changed is in [`CHANGELOG.md`](../CHANGELOG.md), and what was tested on real equipment is in [`SUPPORT.md`](SUPPORT.md). Bugs and requests are GitHub Issues; a fix closes its issue from the commit (`Fixes #N`) and adds a line under `[Unreleased]` in `CHANGELOG.md`. Release steps: `CONTRIBUTING.md` → "Releasing".

Deferred past 0.9.0 (decided 2026-11-09):
- ⏳ Tokens are kept in `localStorage`, so an XSS would expose them; the CSP is the guard. Consider an httpOnly, SameSite refresh-token cookie. Logout still revokes only the refresh token (a password change or reset ends every session at once).
- ✅ A browser E2E smoke test (built 2026-11-11): `e2e/` (Playwright, one test) and `.github/workflows/e2e.yml` (not a required check). It installs with `deploy/install.sh -y --build`, signs in, adds a device with "Add credential" from the device form, tests it, backs it up twice with a config change between, checks the History tab's diff, and takes an application backup (so `pg_dump`/`tar` in the image are exercised on every PR). The device is a stand-in Cisco IOS switch over SSH (`e2e/fake-switch.js`) on the runner, reached through the Compose network's gateway with `SSH_PORT` set by an override. Not covered: cloud integrations, discovery, the Network Map, viewers' and operators' views, phone layout.
- ⏳ arm64 images (the release publishes amd64 only; `install.sh --build` builds on an arm64 host).
- ⏳ Deferred major upgrades: Prisma 7 (`prisma` + `@prisma/client` together; fails CI as a bump), Vuetify 4, ESLint 10 (both tiers) and Express 5 (all fail CI as bumps), Pinia 4 (passes CI, but no breaking-change notes and a new npm releaser; check against the running UI first). Jest 30 and supertest 7 (backend, dev only) pass CI. Their Dependabot PRs (#64, #65, #67–#70) were closed on 2026-11-09; Dependabot opens new ones for later versions.
- ⏳ CodeQL (first scan 2026-10-30): two real findings fixed in `v0.9.0-beta.7` (sort key lookup, base URL trim). Left open as accepted or tracked: request forgery in `cx-switch-api.js` (connecting to operator-entered device IPs is the product), disabled certificate validation for AOS-CX REST (switches use self-signed certificates; an opt-in verify/pin setting would close it), tokens in `localStorage` (the httpOnly cookie item above), and the first-admin password printed once by `user-manager.js` (by design).
- Dev-only Dependabot alerts, dismissed as tolerable risk on 2026-11-09: `minimatch` 10.2 (moderate; nodemon in the backend, ESLint plugins and `@vue/test-utils` in the frontend) and `deepmerge` 4.3.1 (low, under Jest 29; no fixed release). Neither ships in the images.
- Accepted: a moderate `uuid` advisory inside `bull` (the fix is a breaking bull major, and bull doesn't pass the affected argument).
- Considered and not done: a browser first-run setup (a one-time token from the log), which would add new auth surface. Revisit if the installer isn't enough.

Deferred past 0.9.1 (release review, 2026-12-07; the fixes it found are in `CHANGELOG.md` `[Unreleased]`, "Found after `0.9.1-beta.5`" and Security):
- ⏳ **Device trust**: pin each device's SSH host key and AOS-CX/NETCONF certificate on first contact (like the SFTP destination's host key), refuse a change until an operator accepts it. Today an operator can point a device at another address and link any stored credential, which then goes there (with a Cisco enable secret); `SECURITY.md` "Device trust" says so. Covers the CodeQL request-forgery and certificate-validation alerts on `cx-switch-api.js`.
- ⏳ Device merge leftovers: `PortClient.goneDetail.deviceId` (the "moved to" link), device ids in automation trigger configs and Network Map layout keys still name a merged-away device.
- ⏳ Upgrade commands (item 18): bare metal runs `npm ci` as root in the downloaded tree; no signal traps (an interrupt between the two moves leaves no tree at the path); relative bind mounts in `docker-compose.override.yml` aren't carried to the new tree; `nethelper-admin restore` wants the archive before `--dry-run`.

**Major-feature targets** (decided 2026-11-12; the version is the earliest, not a promise):
| Version | Feature | Where |
|---|---|---|
| 0.9.2 | **STP state per port on every switch platform**, plus an STP alert rule (chosen 2026-11-30; AOS-CX already has it in 0.9.1) | item 3, "STP state per port" |
| 0.9.3 or later | **Config restore & rollback** (direct AOS-CX, Junos first) | item 20 |
| 0.9.4 or later | **Compliance & drift engine** | item 10 |
| 1.0.0 or later | **Scale-out** (multiple backend instances) | item 12 |
| 1.0.0 | **Automation engine GA** (drops the "experimental" label) | item 3b, "GA criteria" |

---

## 🔮 Future Enhancements

### 1. Real-time Updates from Cloud Providers (webhooks / event streams)

**Priority**: Medium
**Status**: Mist shipped 2026-10-19 (event stream); Central deferred (webhooks only, needs a public endpoint)

- ✅ Polling baseline (2026-10-19, branch `feature/cloud-status`): until now cloud sync ran only when someone clicked it, so cloud status and the cloud-offline alert went stale in between. Sync now also runs hourly (`CLOUD_SYNC_INTERVAL`), and a status refresh runs every 5 minutes (`CLOUD_STATUS_INTERVAL`, `services/cloud-status.service.js`, provider `listStatuses()`). It updates status, IP, firmware, connection and config state for devices sync already created, pushes `device:status:update`, and drives the cloud alerts. Mist costs one call per 1,000 devices, Central one per 100. Run live against both clouds.
- ✅ Mist event stream (2026-10-19, branch `feature/cloud-events`; `docs/MULTI_VENDOR_ROADMAP.md` §8f): one outbound WebSocket per Mist org (`services/cloud/`), subscribed to every site's device stats; no public URL needed. Checked live first (`probe-cloud.js --stream`): the stream carries no device status and a disconnecting device just goes quiet, so it triggers the status refresh (a device held offline starts reporting, or an online one's report expires) instead of deciding status itself. Every (re)connect resyncs. Port link changes and restarts from the stream, and every cloud status change (both clouds), are recorded as `DeviceEvent` rows with source `cloud` and shown on the device page's Live tab. Settings → Cloud Integrations shows the stream's state. `CLOUD_STREAM_ENABLED`.
- ✅ Mist on hardware (2026-10-20): unplugged JNAP-01 showed offline after about 3 minutes, and both alerts closed themselves when it came back.
- ✅ Mist port events on hardware (2026-10-20): unplugging JNAP-01's uplink (JNEX-01 `mge-0/0/0`) recorded `port.link.down` within about 45 s; replugging recorded `port.link.up`, and JNAP-01's alerts closed themselves about 25 s later.
- [ ] **Central webhooks (deferred).** New Central has no stream NetHelper can open; it delivers alerts (e.g. "AP Rebooted", with `operation` Add/Update and `state` Active/Cleared) by HTTP POST to a URL it calls, set up under Alert Management, or through the GreenLake event framework (CloudEvents, `/events/v1beta1/subscriptions`). That needs a public HTTPS endpoint, which an in-house install usually doesn't have. Classic Central's protobuf streaming API is not available on New Central. Until then Central stays on the 5-minute refresh. When it is built: `POST /api/v1/webhooks/<integration>` with a per-integration secret (verify GreenLake's signature), map alerts onto the same status-refresh trigger, and show the last delivery in Settings. Meraki is in the same position (webhooks only).

#### Related Documentation
- [Mist WebSocket API overview](https://www.juniper.net/documentation/us/en/software/mist/automation-integration/topics/concept/websocket-api-overview.html)
- [New Central alert webhooks](https://developer.arubanetworks.com/new-central/docs/alert-with-webhooks), [GreenLake webhooks guide](https://developer.greenlake.hpe.com/docs/greenlake/services/event/public/guide)
- Backend: `backend/src/services/cloud/` (stream), `backend/src/services/cloud-status.service.js` (status refresh)

#### Notes
- This complements the ICMP ping monitoring (Item 1) rather than replaces it
- Webhooks from Aruba Central show their view of device status
- ICMP ping provides our on-prem view of reachability
- Having both sources creates a comprehensive status picture

---

## 📋 Additional Future Items

### 2. Device Alerting
**Priority**: Medium
**Status**: ✅ v1 in `v0.9.0-beta.1` (2026-10-20): stateful, in-app alerts; email/webhook notification channels in `v0.9.0-beta.4` (2026-10-24). The items under Deferred below are still open

Shipped (`services/alert.service.js`, rules in `constants/alert-rules.js`, page `/alerts`):
- ✅ Stateful alerts: one unresolved alert per condition and subject (`Alert.openKey` unique), occurrences counted, auto-resolve when the condition clears, acknowledge/resolve by operators. Resolved alerts pruned after `ALERT_RETENTION_DAYS` (90).
- ✅ Built-in rules: device offline (ping), device offline (cloud, at sync and, since 2026-10-19, on the 5-minute status refresh), config out of sync (cloud, 2026-10-19: Central's "Out of sync" on an online device, 10-minute settle; Mist's `config_status` has no known out-of-sync value yet), PoE fault and live monitor lost (Always-monitor devices only), config/scope backup failed, cloud sync failed. Admins toggle each and set severity and settle time (Settings → Alerts). Settle time drops conditions that clear quickly (PoE boot bounce).
- ✅ UI: Alerts page (status tabs, severity/rule/search filters, bulk actions), app-bar bell with the open critical+warning count, critical alerts pop up and stay pinned in the status bar until acknowledged or resolved (since 2026-11-10 warning/info alerts only flash in the bar and stay out of its history: the bell, the Alerts page and Activity already keep them), dashboard "View Alerts" count. Replaced the client-only alert list in `stores/notifications.js`, which nothing on the backend fed.
- ✅ Fixed on the way: a PoE port leaving a fault for a state other than delivering emitted no event; it now emits `port.poe.down`.
- ✅ Automations and alerts (2026-10-16): an Alert trigger (opened/resolved, rule filter, minimum severity, optional device group) starts automations; Raise/Clear/Acknowledge Alert steps. Automation alerts use rule `automation.raised` with a key shared across automations (one raises on "opened", another clears on "resolved"); an automation never clears a built-in alert and never triggers on `automation.raised`. See item 3a below for the engine.

- ✅ **Notification channels** (2026-10-23, branch `feat/alert-notify`): email and webhook delivery of alerts, Settings → Notifications (admin only).
  - Model `NotificationChannel` (`type` email|webhook, `config`, `minSeverity`, `rules` (empty = every built-in rule; `automation.raised` only when named), `enabled`, last delivery status/error; migration `20261023150000_notification_channels`; in `OWNED_MODELS`). Webhook URL and header values field-encrypted; the API returns `***` and a URL hint (scheme + host), and a blank or `***` value on update keeps the stored secret.
  - Delivery: `services/notification-channel.service.js` listens to the alert service's `opened`/`resolved` events (never a bump) and queues one `deliver` job per matching channel on the existing Bull `notification` queue (`jobs/notification.job.js`; 3 attempts, exponential backoff from 10 s). The channel records success, or the failure on the last attempt; a failed delivery is logged, never an alert. Channels are cached in memory (60 s, dropped on every write).
  - Email: `services/notification.service.js` (rewritten; the old uncalled helpers that swallowed errors and logged webhook URLs are gone): nodemailer from `SMTP_HOST`/`PORT`/`SECURE`/`USER`/`PASS`/`FROM`, only `SMTP_HOST` required. Webhook: JSON POST (`event` `alert.opened|resolved|test`, `text` for Slack/Teams, `alert{…}` with a link built from `APP_BASE_URL`, else the first `CORS_ORIGINS`), 5 s timeout, no redirects, http(s) only (http flagged in the UI). Errors never carry the URL.
  - API (admin only): `GET`/`POST /settings/notification-channels`, `PUT`/`DELETE /:id`, `POST /:id/test` (sends a sample now; not retried or recorded). UI `components/settings/NotificationChannels.vue` (store `stores/notificationChannels.js`): list with last delivery, add/edit, enable switch, Test, and a warning when email channels exist but SMTP isn't set.
  - Docker Compose passes the SMTP vars and `APP_BASE_URL` from `deploy/.env`; the bare-metal env template lists them.
  - ✅ **Email server in the app** (2026-11-27, `feat/scale-guards`, for beta.3; prompted by step 5's first test, where the dev `.env`'s template SMTP values met Gmail's 535): Settings → Notifications → **Email server** card (`components/settings/EmailServerSettings.vue`, presets in `models/email-server.js`: Gmail, Microsoft 365, other), single-row `EmailServerConfig` (migration `20261127200000_email_server_config`; password field-encrypted, in `key:rotate`), `services/email-server.service.js`: `SMTP_HOST` in the environment wins and the card is read-only; else the saved row, applied without a restart (the transport is rebuilt when the settings change). Security `starttls` (required) | `tls` | `auto` (when offered; the env default). From defaults to the login when it is an address. **Check sign-in** (`transport.verify()`) and **Send test** check the card's unsaved fields (the stored password when left blank). `explainSmtpError()` maps nodemailer errors to what to change (535/534 with Gmail and Microsoft 365 hints, 530, refused From/recipient, DNS, refused, TLS on a STARTTLS port, STARTTLS on 465, no STARTTLS offered, certificate, timeout), keeping the server's words; channel deliveries and tests use it too. Timeouts 15 s/15 s/30 s instead of nodemailer's two minutes. Measured against smtp.gmail.com: 535 on 587 and 465, "wrong version number" for TLS on 587, and STARTTLS on 465 closing after ~10 s ("Connection closed unexpectedly").
  - ⏳ Live check (the maintainer, 2026-10-23): a test send to a real mailbox and a Slack/Teams webhook, then a `device.offline` alert notifying once on open and once on resolve. Checked so far against a local HTTP listener only.
- ✅ Cloud alarms through the same channels (2026-10-25, the maintainer's choice over a NetHelper port-flap rule; migration `20261025180000_notification_cloud_alarms`): a channel with **Also send cloud alarms** gets one message when a cloud alarm is raised and one when a stateful one clears, at its minimum severity, optionally only for named alarms (`cloudAlarmNames`, matched ignoring case/spaces/underscores, so "Port flap" covers Central's Port Flap and Mist's Marvis `port_flap`). Only alarms raised or cleared in the last hour are sent, so a backfill doesn't flood. Background: both clouds already detect port flaps (Central Port Flap, default 40 in 10 min; Mist only with a Marvis licence), but cloud alarms never became NetHelper alerts, so nothing delivered them. Deferred: a NetHelper flap rule for cloud-less AOS-CX (live monitor events), only if asked.
- ⏳ Later: SMS/PagerDuty, per-user subscriptions, digests/quiet hours.

Also open from the cloud plan (2026-10-19), to check on hardware:
- ✅ Mist stream: JNAP-01 unplug/replug confirmed on 2026-10-20 (phase 7). JNEX-01 port events confirmed too (above).
- ✅ "Config out of sync" alerts opened for Sw-CoreA/Sw-CoreB (confirmed 2026-10-20).
- ✅ `/map` viewed in a browser with the cloud links (Mist and Central), 2026-10-20.
- ✅ CX credentials for Sw-CoreA, Sw-CoreB and Sw-Access1 fixed; connection tests, polls, LLDP and backups pass (2026-10-20).

Deferred:
- ⏳ Rule scoping (per device, group, site) and custom thresholds; maintenance windows / snooze.
- ⏳ Port-flap detection from `port.link.*` events; API/transport failure alerts beyond backups.
- ✅ Open-alerts banner on the device page (2026-10-25, `components/devices/DeviceAlertsBanner.vue`): the device's unresolved alerts, colored by the worst severity, linking to `/alerts?deviceId=`.
- ⏳ Multi-instance: settle timers are in memory (same single-instance assumption as the live monitor).

---

### 2a. Cloud alarms (read-only mirror of Mist / Central active alarms)
**Priority**: Medium
**Status**: ✅ Feed-first version merged to `master` 2026-10-23 (`6925242`), shipped in `v0.9.0-beta.4` (2026-10-24). The active-alarm dashboard card, the History tab row and local silences below are still deferred; the open questions below still apply to them.

**What was built (2026-10-23)**, a smaller first step than the design below, chosen because the Activity feed (item 14) asks only "what happened, when", which fits what both clouds return:
- `CloudAlarm` table (migration `cloud_alarms`), not `DeviceEvent`: a Central alert names no device in a field, and `DeviceEvent` needs one. `deviceId` is optional (`SetNull` on delete, re-pointed on merge); `integrationId` is a plain column.
- Provider capability `alarms`, `listAlarms({ since })` → `{ alarms, activeIds }`. **Mist**: org alarm search, groups `infrastructure` and `marvis`, point events (`status: 'event'`) unless the alarm carries `status`; display names from `/const/alarm_defs`. **Central**: the active/deferred list (authoritative active set, so a stored alert missing from it clears with no reason) plus a newest-first sweep back to `since`.
- Left out because NetHelper records them itself: Mist `device_/switch_/gateway_` down/reconnected and `device_/switch_restarted`; Central System alerts named "… Offline". Central "Switch Reboot" is kept.
- `services/cloud-alarm.service.js`, polled by `pollCloudAlarms` on the cloud queue (`CLOUD_ALARMS_ENABLED`, `CLOUD_ALARM_INTERVAL` 5 min, `CLOUD_ALARM_RETENTION_DAYS` 30; a restart backfills from the newest stored alarm, at most 7 days). Device link only on a unique match: serial (also as a word in Central's summary, e.g. "Switch Reboot"), MAC, hostname, then device name as a whole word in the summary (not names that are IPs or under 3 characters). Otherwise the alarm is about its site. Socket `cloud:alarms`.
- Activity feed category `cloud-alarm` (on by default): raised items, cleared items for stateful alarms with the reason (a Central timer clear says the problem may not be fixed), repeats of one alarm on one device/site within 10 minutes folded.
- 2026-10-25: notification channels can deliver cloud alarms (item 2, 'Cloud alarms through the same channels').
- First live poll (2026-10-23): Central "Lab Central" stored its active "IPsec SA Down" site-level (its summary names two gateways). Mist "Lab Mist" still returns nothing until alarm rules are enabled in its template.

**Goal.** Show the alarms the clouds already raise, without creating NetHelper `Alert` rows (that would duplicate actionable items owned in the vendor cloud):
- When each alarm appeared and cleared, on the device History tab.
- The active alarms from every cloud on the dashboard, gone when the cloud clears them.
- A local silence that hides one alarm occurrence, so a recurrence of the same alarm type shows again.

Never write acks or clears back to the cloud.

**Design so far**:
- **Provider capability `alarms`**: `listActiveAlarms()` returns a normalized alarm: `externalId`, type/name, a common severity scale, raised/last-seen times, summary, site, device serials/MACs.
- **Polling job**: 5 min, with its own env vars, diffing the active set per integration.
  - A new id records a `DeviceEvent` `alarm.raised`; a gone id records `alarm.cleared`.
  - Use the `alarm.` prefix, **never `cloud.`**: the cloud status lane and `recordStateIfChanged` treat every `cloud.*` event as a status state.
  - A failed read clears nothing.
  - At startup, rebuild the active set from `alarm.raised` events with no matching clear.
  - Retention and device merge come free with `DeviceEvent`.
- **Silences** (the maintainer's choices, 2026-10-22): team-wide (operator+, records who and why); one row per `(integrationId, externalId)`, deleted once that occurrence clears. Mirror device-related alarms only (Mist infrastructure/marvis groups, Central System/LAN/WLAN/WAN/Routing/Cluster), widened later through one per-provider constant.
- **Views**: a "Cloud alarms" interval row on the History tab (like the Config row), a dashboard card, and `GET /api/v1/cloud-alarms`.

**Findings log** (newest last; add dated entries):
- 2026-10-22, API docs:
  - Mist `GET /api/v1/orgs/{org}/alarms/search`: time window (`duration`, default `1d`) plus `acked`/`group`/`severity`/`type`; no status filter; `next` paging. Alarm fields: `id` (UUID), `type`, `group`, `severity`, `timestamp`, `last_seen`, `count` (incidents in one alarm window), `status` open\|resolved + `resolved_time`, `switches`/`aps`/`gateways` (MACs), `hostnames`, `acked`. Rate limit 5000 calls/h per token.
  - New Central `GET /network-notifications/v1/alerts`: OData `filter` on `status` (Active\|Deferred\|Cleared), `siteId`, `category`, `deviceType`; cursor `next`, `limit` ≤ 100.
  - Central webhook and stream payloads carry `alertId` (same id through Add → Update/Cleared, so a recurrence is a new id), `impactedEntities.deviceSerial` and `additionalDetails[].deviceSerial`. The stream is `wss://<host>/network-notifications/v1/alert-events`: protobuf inside CloudEvents, same OAuth token, **Advance tier only**.
- 2026-10-22, live, Central ("Lab Central"):
  - The list works, and `filter=status eq 'Active'` / `status in ('Active','Deferred')` work (one transient 502). 2 active, 15 cleared.
  - Item fields: `id` (UUID; the docs' `"22071893000:…"` example is wrong), `key` (UUIDv3, distinct per subject, e.g. per OSPF peer; whether it survives a recurrence is unconfirmed, as no subject repeated), `name`, `category`, `deviceType`, `severity`, `priority`, `status`, `summary`, `createdAt`, `updatedAt` (`""` while active), `clearedReason`, `siteName`, `deferredUntil`, `notes`, `rootCause`, `action`.
  - **No serial, siteId or MAC.** The device appears only in `summary` text ("…stopped receiving data from gateway AVGW.").
  - `alerts/classification?type=impacted_devices` returns counts per alert type only, no serials.
  - **7 of 15 cleared alerts were cleared by timer** (`clearedReason: "Due to clear alert timer configuration"`) and one by "Device went offline", so a Central clear does not always mean the problem is gone.
- 2026-10-22, live, Mist ("Lab Mist"):
  - `alarms/search?duration=30d`: 0 results.
  - The org's alarm template "Default" has `rules: {}`, and its sites set no template of their own, so Mist generates nothing until rules are enabled in Mist.
  - `GET /api/v1/const/alarm_defs` (248 types): only the marvis group's examples carry `status`, and marvis needs a VNA license. The 157 infrastructure types are point events that come in pairs (`switch_down`/`switch_reconnected`, `sw_alarm_chassis_*`/`*_clear`, `*_down`/`*_up`), and most of the clear/up/reconnected types are `default_enabled: false`.
- 2026-10-22, tooling: `probe-cloud.js`'s anonymiser does not scrub identifiers inside free text. Central `summary` kept hostnames, a serial and a public IP, so scrub by hand (or fix the anonymiser) before committing alarm fixtures.

**Open questions** (answer these before planning code):
- [ ] **Mist**: with alarm rules enabled (including the clear/up/reconnected types), capture real infrastructure alarms. Is there really no `status`? Does a pair share anything besides device MAC + type (port or peer in `reasons`)? Is a recurrence a new `id`? Does the org WebSocket serve an alarms channel (`probe-cloud.js --stream '/orgs/<org>/alarms'`)?
- [ ] **Mist**: is there any VNA/Marvis licence in reach (status-based alarms)?
- [ ] **Central**: have recent API releases added device serial/siteId to the alerts list, or an alert detail endpoint? Is the Advance tier (alert stream) an option?
- [ ] **Central**: when a subject recurs, does `key` stay the same while `id` changes? Does `Deferred` show up when an alert is deferred in the UI?
- [ ] **Central device mapping** if REST stays serial-less: link only when exactly one of the integration's device names in the alert's site appears as a whole word in `summary`, else show the alert site-level (dashboard only)? Or dashboard-only for Central?
- [ ] **Central timer clears**: show `clearedReason` on the timeline so a timer clear isn't read as recovery? Cross-check against our own cloud/ping status?
- [ ] **Mist active state** without `status`: treat known down/up pairs as one open interval until the pair arrives, point markers for the rest, and also clear device-offline alarms when Mist reports the device online?

**Re-probe commands** (from `backend/`, `--out` outside the repo):
```
node scripts/probe-cloud.js --integration "Lab Mist" --out <dir> --no-builtin \
  --get '/api/v1/orgs/<org>/alarms/search?duration=7d&limit=100' --get /api/v1/orgs/<org>/alarmtemplates
node scripts/probe-cloud.js --integration "Lab Central" --out <dir> \
  --get "/network-notifications/v1/alerts?limit=100&filter=status in ('Active','Deferred')"
```
Two `--get`s with the same path but different queries write to the same file, so use a separate `--out` for each.

#### Related Documentation
- [Mist Orgs Alarms API (OpenAPI)](https://raw.githubusercontent.com/api-evangelist/mist/refs/heads/main/openapi/mist-orgs-alarms-api-openapi.yml)
- [New Central: List all alerts](https://developer.arubanetworks.com/new-central/reference/getalertlistv1), [alert stream](https://developer.arubanetworks.com/new-central/docs/alerts), [alert webhooks](https://developer.arubanetworks.com/new-central/docs/alert-with-webhooks), [streaming getting started](https://developer.arubanetworks.com/new-central/docs/streaming-api-getting-started)
- Related: item 1 (Central webhooks, deferred) and item 2 (our own alerts).

---

### 3. Live Device State & Performance Dashboards
**Priority**: Medium
**Status**: ✅ AOS-CX in `v0.9.0-beta.1` (2026-10-20): live port/PoE state; Mode/VLAN columns and pushed description changes in 0.9.0. Other platforms are under Deferred below

Shipped on the branch (design: `MULTI_VENDOR_ROADMAP.md` §8c):
- ✅ Always-on, opt-in event monitoring (`Device.liveMonitoring`, `DeviceEvent` table, `device:event`), pushed by AOS-CX REST notifications. Works on Central-managed switches (read-only local access). Validated on a 6200F (ML.10.16.1010), including a PoE cut pushed from Central.
- ✅ Device page **Live** tab: port grid (link, speed, PoE status and draw), per-port throughput from counter deltas, CPU/memory, recent events. Polled only while open.
- ✅ Live tab **Mode** and **VLAN** columns, and a live port description (2026-11-09, branch `feat/live-vlan`): read from the switch with the port state and subscribed on the same notification topics (the description used to wait for the 10-minute resync). Access shows the VLAN, a trunk `Native:` / `Allowed:`, a LAG member its LAG's VLANs. Parsing reuses the topology VLAN parser's applied-first rules (`cx-live.js`). Checked on hardware: every kind of change was pushed within seconds (maintainer checklist above).
- ✅ Fixed on the way (found on hardware): AOS-CX config backups and firmware/system polls over local REST used HTTP Basic auth, which AOS-CX refuses; they now use cookie sessions.

- ✅ Device **History** tab (2026-10-22): ping and cloud status lanes plus a combined "do they agree" lane, from `ping.*` (new, source `ping`) and `cloud.*` `DeviceEvent`s (`services/device-history.service.js`, `GET /devices/:id/history`), with config-backup and restart markers; a backup with `hasChanges` brackets the change between it and the previous success. Per-source seen times on `Device` (`pingLastSeen`, `cloudCheckedAt`, `cloudLastSeen`, migration `20261022120000_device_seen_sources`; since 2026-10-23 the refresh's time is per integration, `CloudStatusCheck`) drive the Last Seen card (`frontend/src/models/device-seen.js`).

Deferred:
- ✅ "Who has this address?" (2026-10-22): device page banner button, `services/address-lookup.service.js`. Clouds answer through the providers' `findByAddress(ip)` (Mist and Central, 2026-10-22): their devices and the clients seen with the IP, with the switch port or AP; a client's MAC stands in for the neighbor table's when the address is off the host's segment.
- ✅ Shared addresses (2026-10-25, the maintainer's choice of the ping-monitor option over changing `effectiveStatus()`): a cloud-managed device its cloud reports offline, sharing its IP with a device that can be answering (its cloud reports it online, or directly managed), is no longer pinged. The ping monitor (`splitSharedAddresses`) clears its ping result once (`pingStatus` null, `ping.unknown` event naming the device that answers, its ping alert resolved), so it shows its cloud's `offline` instead of `warning`, everywhere `effectiveStatus()` is used, without changing it. The device page explains why in place of the warning banner. Any other shared address (every holder offline, plain duplicates) is pinged for each device as before.
- ✅ The device page no longer shows "Failed to Load Device" on a 429: it keeps the page and retries after `Retry-After`, as the Devices table does (2026-10-23).
- ⏳ Mist wireless client search (`/orgs/:id/clients/search`) is mapped from the spec; no wireless client was seen in the live org to check the field names.
- ⏳ Probing the address itself (nmap on one host: reverse DNS, SSH/HTTPS banners and certificate subject) was left out as too heavy; the lookup above covers what NetHelper already holds.
- ✅ Config change diffs from the History tab (2026-11-04): a change window, its backup marker, or the Config changes list under the chart opens the Compare dialog (`components/backups/BackupCompareDialog.vue`, shared with Config Backups) with that backup and the previous success preselected (`changedSinceId` on the marker); operator+, like backup contents.
- ⏳ Who changed a device's config, and exactly when: Mist org audit logs (`/orgs/:id/logs`) and the Central audit trail name the admin; AOS-CX and Junos log commits locally (`show accounting`/`show system commit`). Today the History tab only brackets a change between two backups.
- ⏳ History lanes for the live monitor's session (connected/lost) and the cloud connection state (`cloudConnectionStatus`), and a ping latency series (needs metric history storage, below).
- ✅ Automation event triggers (2026-10-16): done through alerts rather than raw `DeviceEvent`. An Alert trigger fires after the rule's settle time, so a PoE boot bounce never starts a run. A raw `DeviceEvent` trigger is still open if a case needs events no rule covers.
- ⏳ Live state for Junos (NETCONF), AOS-S and IOS-XE (SSH), via the existing poll mode; needs hardware to validate parsers.
- ⏳ Optional syslog receiver as a push source for non-CX switches (one line of switch config; needs an inbound UDP port).
- ⏳ Multi-instance leader lock (Redis) so several backend replicas don't watch the same devices.
- ⏳ Metric history storage (time-series), for the items below.

Enhanced visualization for device performance metrics:
- Historical ping response times (graphs/charts)
- API communication success rate trends
- Device uptime percentage (SLA tracking)
- Comparative performance across device groups

---

### 3b. Automation engine (minimal)
**Priority**: Medium
**Status**: ✅ v1 in `v0.9.0-beta.1` (2026-10-20), still labeled experimental: the builder's graph runs for a small set of nodes

Before this, nothing ran a saved automation: Run Now wrote `pending` Execution rows only, and the old step engine (`automation.service.js`, deleted) read a `workflow.steps` field the schema no longer had.

Shipped (`services/automation/`: `graph.js`, `nodes.js` registry, `engine.js`, `trigger.service.js`; job `jobs/automation.job.js`):
- ✅ Runnable nodes: Manual, Schedule and Alert triggers; Device Property (real fields only) and Alert Severity conditions (true/false outputs); Create Backup, Raise/Clear/Acknowledge Alert actions (more since: see the 2026-11-11 entry below). Per-step "continue on error"; disabled steps pass through. One Execution per run with per-node results.
- ✅ Every other palette node is marked "not runnable yet"; the API refuses to run or activate a workflow that uses one (400 with the reasons). The frontend list (`models/automation-nodes.js`) has a parity test against the backend registry.
- ✅ Fixed on the way: `/automations/builder/:id` had no route (editing a saved automation was broken); Execution rows now cascade with their automation (deleting one with run history failed).
- ✅ Schedule trigger (2026-10-16): cron expression + timezone on the trigger node (presets and a next-runs preview in the builder). `services/automation/schedule.service.js` derives the automation's single `Schedule` row and one Bull repeatable job from it on every save/toggle, and reconciles at startup; `/schedules` is read-only. Manual and Schedule triggers carry their targets (devices and device groups); a scheduled run with no devices for a device step is recorded as failed, not skipped.
- ✅ Run History (2026-10-16): `/automations/executions` (filters by automation, status, started-by; per-step results; live via `automation:started`/`completed`). Cancel works: a queued run never starts, a running one stops before its next step. `Execution.trigger` records manual | schedule | alert:opened | alert:resolved (| config-change since 2026-10-22). Finished runs pruned after `EXECUTION_RETENTION_DAYS` (90). Unattended runs reach the status bar only on failure.
- ✅ Configuration Change trigger (2026-10-22): fires when a device config backup finds a change against an earlier successful backup (a device's first backup never fires it). Optional filters: artifact kind (CLI / structured) and device group; the run gets the device, and the trigger step's output names the backup, the previous backup and the changed kinds. `Execution.trigger` = `config-change`. Detection follows the backup schedule: nothing is pushed from devices yet (see §5, near-real-time config change detection). Cloud-scope backups don't fire it.
- ✅ Builder "Run now" (was a placeholder "Test" button) saves and queues a run. Automation jobs run at most once (`attempts: 1`; the queue default of 3 could repeat steps). Fixed the builder counting vue-flow edges as nodes, which broke its own validation.

Deferred:
- ✅ Per-device run history on the device page (2026-10-25): the Overview's Recent Automation Runs card (`components/devices/DeviceRecentRunsCard.vue`, shown once a run targeted the device), linking to Run History filtered by `?deviceId=`; `automation:completed` now carries `deviceId`.
- ⏳ A run-history retention setting in the UI.
- ✅ Outbound and read-only steps (2026-11-11, `feat/automation-nodes`): **Notification Channel** (sends the step's own subject/message through a channel from Settings → Notifications, so Slack/Teams/webhook addresses stay in the channel; sent at once, not queued, the result recorded on the channel; operators pick from `GET /automations/notification-channels`, names only), **Email** (recipients on the step, the server's SMTP), **HTTP Request** (method, templated URL and body, a body starting `{`/`[` sent as JSON with placeholders JSON-escaped; header values field-encrypted inside `Automation.elements` by `services/automation/secrets.js`, returned as `***`, kept through a masked save, and a masked value with nothing stored behind it refused; loopback/link-local/unspecified addresses refused at connect time (`http-request.js`), no redirects, 10 s, answer cut to 500 characters; non-2xx fails the step), **Run Discovery** (starts a scan on the discovery queue; one already running is reported, not a failure), **Time Window** condition (start/end, days, timezone; past midnight belongs to the start day). Templates gained `{{change.kinds}}`, `{{link}}` (`APP_BASE_URL`) and every stored device field. Empty subject/message say what happened (alert, config change, or the run) with a link. Fixed on the way: `npm run key:rotate` skipped `NotificationChannel` webhooks and `AppBackupConfig` secrets.
- ⏳ The device-writing actions (reboot, configure, command, firmware) are out of scope until the restore direction (`MULTI_VENDOR_ROADMAP.md` §8b). Also not runnable: Device Status/Threshold/Webhook triggers, User Approval/Custom Script/Device Count conditions, Generate Report/Run Script actions, SMS. The old Slack/Teams/Webhook/Dashboard/Log notification subtypes left the palette (a channel covers them); a saved draft still shows its own.
- ⏳ Alert-trigger runs are capped only by alert dedup; no per-automation rate limit yet.

**GA criteria (target 1.0.0, decided 2026-11-12)**: the "experimental" badge comes off when all of these hold:
- No palette node pretends to run: every node is runnable or removed from the palette (the parity test already enforces the registry).
- Device-writing actions exist only on top of restore (item 20), with an approval step; none ship before it.
- Event triggers (device status, port/PoE `DeviceEvent`s) apply a settle time, since live and cloud events are raw.
- Guard rails: a per-automation rate limit for alert-triggered runs, a run-history retention setting in the UI, and a cap on concurrent runs.
- Compliance outcomes (item 10) are usable as a trigger or condition.
- Run history, cancel and failure reporting stay as they are; unattended runs speak only on failure.
- The builder is checked on hardware-backed flows end to end, and docs describe each node.

---

### 3a. Network Map (topology from LLDP/CDP)
**Priority**: Medium
**Status**: ✅ In `v0.9.0-beta.1` (2026-10-20); VLAN overlay in `v0.9.0-beta.4`, VXLAN overlay in `v0.9.0-beta.8` (design: `MULTI_VENDOR_ROADMAP.md` §8d)

A `/map` page to explore the managed network visually, built from each device's neighbor table plus Discovery hosts.
- ✅ Neighbor collection over existing transports: AOS-CX REST (validated on the 6200F test switch, including under Central management), Junos NETCONF/CLI, AOS-S and IOS-XE SSH (spec-derived parsers, not yet run on hardware). Scheduled (`TOPOLOGY_INTERVAL`, default 6 h) and on demand.
- ✅ Models `DeviceLink`, `DeviceTopologyState`, `TopologyChange`, `MapLayout`; `DiscoveredDevice.subnet` (Discovery now records the swept subnet).
- ✅ Map (vue-flow + dagre): layered auto-layout; nodes draggable by operators, with positions saved per site and shared. Status colors update from `device:status:update`. Neighbors not in inventory are dashed "ghost" nodes, importable when Discovery saw them. Discovery hosts not on the map are grouped by subnet. There is a link-change history drawer.
- ✅ Device page **Neighbors** tab (`GET /devices/:id/neighbors`, "Read now").
- ✅ Cloud neighbor sources (2026-10-19, branch `feature/cloud-neighbors`): a cloud-managed device no direct transport reaches gets its neighbors from Mist (AP LLDP from device stats, switch ports from `/stats/ports/search`) or Central (`/network-monitoring/v1/topology/{site-id}`), one bulk read per integration per collection run (`listNeighbors()`). Run live against both clouds: four Central APs and the cloud-only AOS-S switch, and the Mist AP, now sit on their uplink ports; links seen from a switch's own LLDP and from the cloud merge. Offline devices are skipped, keeping their last links. Captures in `tests/fixtures/mist-live/neighbors-*.json` and `tests/fixtures/central-live/`.
- ✅ API: `GET /topology/graph`, `GET /topology/changes`, `POST /topology/collect` (operator+), `GET`/`PUT /topology/layouts/:scope` (PUT operator+). Socket: `topology:progress`, `topology:updated`.
- ✅ **VLAN overlay** (2026-10-24, branch `feat/vlan-overlay`; `MULTI_VENDOR_ROADMAP.md` §8d): VLAN membership is read in the same topology pass as the links (AOS-CX REST `system/vlans` + interface `vlan_mode`/`vlan_tag`/`vlan_trunks`, LAG members inherit the LAG; Mist `vlan_ids`/`port_mode` from the port stats the neighbor read already fetches, irb from `if_stat`; a Mist-managed EX read over NETCONF still gets Mist's VLANs) and stored as `DeviceTopologyState.vlans`. The map's VLAN picker (`?vlan=`) lights the links that carry a VLAN, dashes the ones where both switches have it but one side doesn't allow it, badges devices that route it, and outlines islands (devices carrying it with no L2 path to a routing device; never claimed across a link we can't see). A "VLAN mismatches" toggle marks every link with a pruned VLAN or differing untagged VLANs; clicking a link opens its details. The CX reads are spec-derived (AOS-CX 10.10 schema): **⏳ check on the 6200F** and capture `aos-cx-live/interfaces-vlans.json`; also confirm Mist lists every allowed VLAN on a trunk port, not only active ones.
- ✅ **VLAN sources, round 2** (2026-11-04, branch `feat/vxlan-overlay`): the CX parser reads `applied_vlan_mode`/`applied_vlan_tag`/`applied_vlan_trunks` first (on FL.10.16 a port with only `vlan access <n>` has `vlan_mode: null`, so most access ports were missing from the overlay; found on the first live capture). Switches whose links come from Central (AOS-S under Central, a CX without a credential) now get VLANs from `network-monitoring/v1/switches/{serial}/interfaces` + `/vlans` (`getSwitchVlans()`, live captures in `central-live/switch-*.json`).
- ✅ **VXLAN overlay** (2026-11-04, branch `feat/vxlan-overlay`; `MULTI_VENDOR_ROADMAP.md` §8d): AOS-CX REST reads VTEPs, VNIs and remote VTEPs in the topology pass (`DeviceTopologyState.vxlan`); the graph gets `vxlan.tunnels` (per-VNI status carried/one-sided/down/unknown), `vxlan.vnis` (local VLAN per VTEP, isolated VTEPs, unresolved peers) and VLAN island bridging over tunnels. The map's Overlay select (VLAN | VXLAN) draws tunnels between VTEPs, with a VNI picker (`?overlay=vxlan&vni=`) and a tunnel details panel. Live on two 6300Fs with a static VXLAN; EVPN (`origin: evpn`) and L3 VNIs are schema-derived.

Deferred:
- ⏳ VLANs over Junos (`get-ethernet-switching-interface-information`, an operational RPC that may avoid the `vlans` ACCESS-DENIED config reads hit; would give a Mist EX its trunk native VLAN) and AOS-S over SSH (`show vlans ports … detail`; only for a direct AOS-S, since one under Central now reads Central). Deferred on 2026-11-04 because JNEX-01 was unreachable and the lab's only AOS-S is Central-managed: both need first contact before shipping a parser.
- ✅ **STP state per port** (2026-11-30, branch `feat/ios-vlans-discovery`, shipped in `v0.9.1-beta.4`; from a live Root Guard block on Sw-CoreA 1/1/25): AOS-CX `stp_instance_ports` on the Ports tab (each client read) and the Live tab (each resync; no STP notification subscription yet), and active cloud alarms shown on the port they name. **⏳ 0.9.2** (decided 2026-11-30; 0.9.1 ships AOS-CX only): the same chip on every switch platform, each built from a captured blocked port (reproduce on the 3560E: a second cable between two of its ports, or a switch with a better priority behind Root Guard):
  - Cisco IOS: `show spanning-tree inconsistentports` (the guard per port) and `blockedports` in the Port Identity session; only their empty form is captured (`ios-live/`).
  - Mist-managed EX: `stp_state`/`stp_role` in the port stats the map already reads (no reason field; only forwarding/designated or empty seen so far).
  - AOS-S (`show spanning-tree`) and directly managed Junos (NETCONF STP interface RPC): nothing captured yet; capture on the 2930F and EX4000.
  - An alert rule for an inconsistent port where no cloud alarm covers it (directly managed switches), and STP topics on the AOS-CX live notification stream so the Live tab updates without a resync.
- ✅ **Cisco IOS VLANs** (2026-11-30, branch `feat/ios-vlans-discovery`, shipped in `v0.9.1-beta.4`): read over SSH in the neighbor session (`parsers/ios-vlans.js`); ✅ run on the 3560E the same day (a native VLAN left off the allowed list, shut SVIs; both fixed).
- ⏳ VLAN overlay: the AP check (an SSID's VLAN not allowed on the AP's switch port), Central gateway VLANs, config-backup parsing as a fallback, a device-page Ports tab (port, mode/native/tagged, neighbor, mismatch notes), VLAN changes in the Activity feed.
- ⏳ VXLAN overlay: Junos VTEPs over NETCONF (`get-ethernet-switching-vxlan-rvtep-info`, `get-evpn-instance-information`), Mist's `evpn_topologies` as fabric context (roles, pods; intended design, not tunnel state), Central NetConductor fabrics, EVPN BGP session state, an alert rule for a tunnel going down or one-sided, tunnel changes in the Activity feed.
- ⏳ Run the remaining spec-derived parsers against real output: Junos CLI, and IOS CDP detail (IOS LLDP was run on a 3560E on 2026-11-11, AOS-S on 2026-10-20).
- ⏳ Endpoint attachment from switch MAC tables (AOS-CX `system/vlans/*/macs`), so Discovery hosts hang off their switch port, plus a "where is this MAC/IP?" search.
- ⏳ Live link-state edges (color an edge from `device:event` port changes for live-monitored devices).
- ⏳ Manual links and annotations for things LLDP can't see (ISP handoff, unmanaged switches).

---

### 4. Automated Device Discovery
**Priority**: Medium
**Status**: ✅ Completed (2026-07-06)

Automatically discover devices on the local network:
- ✅ Network scanning for Aruba devices (nmap ping/ARP sweep of configured or auto-detected subnets)
- ✅ Auto-detection of device types (Aruba/HPE MAC OUI match + TCP port fingerprint; Central inventory match is authoritative)
- ✅ Suggestion to add discovered devices (import into inventory with pre-filled name/type/serial)
- ✅ Conflict resolution with existing devices (IP/MAC/serial conflict detection; "merge into existing" option)
- ✅ Cross-check against Aruba Central inventory by MAC (gracefully degrades when Central is unreachable)

**Implementation:**
- Backend: `src/services/discovery.service.js`, `src/jobs/discovery.job.js`, `src/controllers/discovery.controller.js`, `src/routes/discovery.routes.js` (`/api/v1/discovery/*`), Bull `discovery` queue, models `DiscoveryScan` + `DiscoveredDevice`
- Frontend: `src/views/devices/DeviceDiscoveryView.vue` (route `/devices/discovery`), `src/stores/discovery.js`, `src/services/discovery.service.js`
- Real-time: WebSocket events `discovery:progress` / `discovery:completed` / `discovery:failed`
- Requires `nmap` on the backend host (installed). Env: `DISCOVERY_SCAN_TIMEOUT`

**Multi-vendor follow-up:** ✅ done 2026-10-19 for Juniper: Juniper and Mist OUIs, the cross-check covers every active cloud integration and keeps each match's vendor/platform/provider, imports keep them, and `DiscoveredDevice.isArubaVendor` → `matchedVendor Vendor?` (`DiscoveryScan.arubaHosts` → `vendorHosts`). Also fixed: a cloud match never suggested a device type. ✅ Cisco (2026-11-30): the IEEE registrants "Cisco" and "Cisco Meraki" set `matchedVendor: cisco` (Juniper's IEEE prefixes too), and a host imported as a switch gets platform `ios-xe` (Juniper: `junos`), so it reaches the IOS transports without an edit.

---

### 5. Configuration Backup Scheduling
**Priority**: Medium
**Status**: ✅ Completed (2026-07-06)

Scheduled configuration backups with:
- ✅ Automated backup on cron schedule (Bull repeatable jobs per schedule, timezone-aware; device selection by all/type/specific)
- ✅ Configuration diff detection (SHA-256 change detection per device; unified-diff comparison between any two versions)
- ✅ Rollback capability — first iteration is **view / diff / download** (browse versions, compare, download to apply manually). Automated push-to-device restore is intentionally deferred (see note below).
- ✅ Pasteable backups (2026-10-16) — AOS-CX backups now hold the **CLI text** (`GET /configs/running-config`, `Accept: text/plain`, verified on the 6200F) next to the REST JSON, as `ConfigBackupArtifact` rows (kind `cli`/`structured`). The UI shows a tab per artifact with Copy/Download and a hint for applying it by hand (SSH, Central, Junos `load set terminal`). The Compare dialog toggles between kinds. The migration backfilled one artifact per existing backup.
- ✅ Cloud-scope backups (2026-10-16) — `ScopeBackup` + `scope-backup.service.js`: read-only backups of a cloud's org/site configuration, which is where AP config lives. **Mist implemented** (fixture-validated only; no live tenant yet). **Central implemented 2026-10-16** and verified live (global scope, site collections, sites, device groups; assignments + scope-local objects + the profile library; `MULTI_VENDOR_ROADMAP.md` §8b). Secrets in scope bundles (Central RADIUS shared secrets come back in plaintext, Mist PSKs) are replaced by keyed HMAC fingerprints (`utils/config-redact.js`). "Cloud Scopes" tab on the backups page; `POST /api/v1/backups/scopes/run`; schedules opt in with `includeScopes`.
- ✅ SSH shell fix (2026-10-16): `ssh-device.service.js` typed `no page` 600 ms after opening the shell, before the device's first prompt. The 6200F shows its prompt about 3.6 s in, so that late prompt was taken as the end of `no page` and every output shifted by one: `show running-config` came back as the `no page` echo, and `show version` was wrong the same way. `driveShell` now waits for the first prompt (it answers AOS-S "Press any key" and sends one newline as a nudge) and ends each command on that exact prompt. The AOS-CX `Current configuration:` header is dropped. Verified live: SSH and REST CLI text match line for line (191 lines). `tests/unit/ssh-shell.test.js` reproduces the timing.
- ✅ Backup retention policies (per-schedule retentionDays + retentionMaxCount, 0 = unlimited; pruned after each run)
- ✅ Export to external storage — **Git mirror shipped 2026-09-14** (opt-in; commits every captured config, optional `git push` to a remote for off-box replication). S3/NFS export still deferred.

**Implementation:**
- Backend: `src/services/config-backup.service.js`, `src/jobs/config-backup.job.js`, `src/controllers/backup.controller.js`, `src/routes/backup.routes.js` (`/api/v1/backups/*`), Bull `config-backup` queue, models `BackupSchedule` + `ConfigBackup`, schedule sync on server startup
- Frontend: `src/views/devices/ConfigBackupsView.vue` (route `/devices/backups`), `src/stores/backups.js`, `src/services/backup.service.js`, `src/components/backups/ConfigDiffViewer.vue` (hand-rolled colored unified-diff viewer)
- Config source: routed per device by management mode (see "Direct-managed device support" below) — Central API, AOS-CX REST, or SSH; stored to local disk under `BACKUP_STORAGE_PATH`
- Git mirror (2026-09-14): `src/services/git-backup.service.js`, model `GitBackupConfig`, admin routes `/api/v1/settings/git-backup`, UI `frontend/src/components/settings/GitBackupSettings.vue`. Shells out to the system `git` binary — no library dependency. One repo, one directory per device serial holding the config plus a `meta.json` sidecar; the filename follows the captured `format` (`.cfg` / `.set` / `.json`), which is now persisted on `ConfigBackup.format` instead of being discarded. Commits only when the config actually changed (the dedup the flat-file store cannot do), pushes once per batch. **Additive and best-effort**: the flat file remains authoritative, and neither a commit nor a push failure can fail a backup. **Retention deliberately does not prune Git history** — rows and flat files are pruned as before, so the repo is the long-term archive under a bounded working index.
- Real-time: WebSocket events `backup:completed` / `backup:failed` / `backup:run:completed`

**Deferred follow-ups (next iteration):**
- Automated restore/rollback (now item 20, target 0.9.3 or later). Direction set 2026-10-16 (`MULTI_VENDOR_ROADMAP.md` §8b): a `restore` transport operation, **only** where the apply is atomic with rollback (Junos NETCONF `commit confirmed`; direct AOS-CX REST `PUT /fullconfigs/running-config` from the JSON artifact after a checkpoint). Hard refusal for `managementMode === 'cloud'` or `cloudManaged`. No SSH-paste restore. Admin-only, with a preview diff, an audit entry, and a pre-restore backup.
- Cloud configuration writes (edit Central profiles / Mist templates through the API). A separate feature from device restore, not started.
- Central scope backups: per-device effective config (`view-type=EFFECTIVE` returns 400 on 2026-10-16) and device-level scopes are not captured. Revisit if Central documents an effective-config read.
- S3-compatible and NFS export targets
- Near-real-time config change detection (added 2026-10-22). Today a change is noticed only when a backup runs, so the automation Configuration Change trigger (§3b) fires on the backup schedule. Candidates: an AOS-CX REST notification subscription for config changes (the live monitor already holds the socket), Junos commit notifications (syslog `UI_COMMIT` or NETCONF notifications), the Mist audit-log stream, and Central webhooks. The detected change would queue a backup, which then fires the trigger as now. Not started.
- Git mirror follow-ups: browse/restore from a commit in the UI (`GET /api/v1/backups/:backupId/history` already returns the device's commit log), and `git gc`/shallow-clone tuning if a large fleet makes the repo unwieldy
- ✅ ~~SSH-based config pull for non-cloud-managed devices~~ — completed (2026-07-06), see below

---

### 5a. Direct-managed (non-Central) device support
**Priority**: Medium
**Status**: ✅ Completed (2026-07-06)

Support devices managed directly on the local network rather than through Aruba Central, and pull their configs over the right transport.

- ✅ `Device.managementMode` enum (`central` | `direct`). Central-synced devices are `central`; manually-added and discovery-imported devices default to `direct`.
- ✅ Config-backup transport routing: `central` → Aruba Central API; `direct` + AOS-CX → device REST API (reuses the existing `backupPoller`); `direct` + other (AOS-S, CLI-only) → **SSH `show running-config`**.
- ✅ New `ssh-device.service.js` (ssh2): interactive shell, disables paging, handles legacy KEX/cipher algorithms common on network gear, per-platform command profiles (AOS-S / AOS-CX / generic).
- ✅ Direct polling parity: firmware/system pollers fall back to SSH `show version` for non-CX direct devices.
- ✅ Connection test routes to SSH for direct non-CX devices (existing `POST /api/v1/device-api/test/:deviceId`).
- ✅ Frontend: Central/Direct chip on device list + detail; "Test Direct Connection" action on directly-managed devices; management-mode + credential selectors in the add/edit device dialogs.

**Implementation:**
- Backend: `src/services/ssh-device.service.js`; routing in `config-backup.service.js` (`pullConfig`/`isCxSwitch`), `device-poller.service.js` (`isCxRestCapable` + SSH fallbacks), `device-api-test.controller.js` (`useSshTransport`); `managementMode` on Device schema + validation + discovery import
- Frontend: `DeviceTable.vue` (Managed column), `DeviceDetailView.vue` (chip + test action), `DevicesView.vue` (add/edit selectors)
- Dependency: `ssh2`. Env: `SSH_PORT`, `SSH_CONNECT_TIMEOUT`, `SSH_COMMAND_TIMEOUT`
- Note: AOS-CX config pull returns both the CLI text and the JSON running-config over REST (since 2026-10-16; JSON-only before). AOS-S/CLI devices return raw CLI text. Every artifact is checksummed and diffed the same way.

**Deferred:** SSH enable/privileged-mode escalation prompts, SSH key auth (currently password auth), and richer `show version` parsing into structured fields.

---

### 5b. Central-managed detection & config-write guardrails
**Priority**: High
**Status**: 🔨 Core implemented (2026-07-08) — switch-side probe, schema fields, backup
routing, and UI shipped and verified against live hardware. Remaining: Central-side
group/monitor-only enrichment and restore guardrails (restore itself still deferred). The
OAuth blocker found by the 2026-07-08 endpoint triage was the token request itself: it
posted `client_credentials` to the API gateway instead of HPE GreenLake SSO. Fixed 2026-10-16
(GreenLake API clients, cluster picker) and verified live the same day; first contact also
fixed the inventory field mapping (serial/status/last-seen). A full live sync is still to run.

`Device.managementMode` records record provenance, not the switch's own view of config
ownership. A CX switch connected to Central in **managed** mode rejects local config writes
(and with `configuration-lockout central managed`, blocks them outright), which affects
config backup/restore. Plan: probe the switch's `GET /rest/v10.xx/system/aruba_central`
resource (authoritative), optionally enrich from Central group properties
(`monitor_only_cx`), persist as new `centralManaged*` fields, prefer CX REST for config
reads, and block direct config writes to Central-managed switches. Also triage the
classic-vs-New-Central endpoint mix in `aruba-central.service.js` (the `central` backup
path via `getDeviceConfiguration` is likely broken on a New Central tenant).

Switch-side probe facts: `docs/hardware/AOS_CX_NOTES.md` ("Central management probe").

---

### 5c. Multi-Vendor Support (Juniper + Cisco)
**Priority**: High
**Status**: 🔨 Phases 0–2 complete (2026-07-12) — vendor abstraction + multi-cloud
groundwork shipped (Aruba behavior unchanged), Juniper Mist live as the second cloud
platform, and Junos devices reachable directly over NETCONF. Phase 3 (Meraki) is a
preview: built from Cisco's API spec on `wip/meraki` (2026-11-10), first run read-only
against one live organization and merged to master on 2026-12-01 and shipped in `v0.9.1-beta.4` (`docs/MERAKI.md`). Phase 4
(Cisco IOS / IOS-XE direct over SSH) built 2026-11-11 and first run on a 3560E.

Extend device support beyond Aruba to Juniper (Mist cloud + Junos direct SSH) and Cisco
(Meraki Dashboard API + Catalyst direct SSH). MVP bar per vendor: inventory sync + status,
config backup, connection testing.

**Phase 0 (done):** explicit `vendor`/`platform` fields on Device; `CloudIntegration` table +
`BaseCloudProvider`/`CloudProviderFactory` abstraction with Aruba Central as the first
implementation; declarative transport-routing matrix generalizing `pullConfig()`;
`/settings/cloud-integrations` multi-row CRUD API + `CloudIntegrations.vue`; junos/cisco-ios
SSH profiles staged. **Multiple cloud environments are supported simultaneously** — including
several tenants of the same platform (e.g. two Central accounts + a Mist org) — with each
inventoried device attributed to its owning integration. The old `aruba-central.service.js`
is gone; its unverified classic endpoints are quarantined behind typed `CapabilityError`s.

**Phase 1 (done):** Juniper Mist provider — token auth, org-scope validation, paginated
inventory, live stats enrichment, and config backup of Mist-managed EX/SRX devices as
canonical-JSON snapshots of their Mist config object (Mist is intent-based; it has no
running-config — that comes over SSH in Phase 2). Regional-cloud picker in the UI.

**Phase 2 (done):** Junos direct over **NETCONF** (not SSH — the roadmap's original call was
reversed; see the doc). Hand-rolled RFC 6241/6242 client over the ssh2 `netconf` subsystem,
zero new dependencies, because CLI screen-scraping is fragile in a way framed NETCONF
messages are not. Config is pulled as committed set-format. **NETCONF is not enabled by
default on Junos**, so a device that refuses the subsystem is detected and falls back to the
SSH CLI automatically.

**Implementation:**
- Backend: `src/constants/vendors.js`, `src/utils/transport-router.js`, `src/services/cloud-providers/` (base + factory + aruba-central + mist providers), `src/services/device-api/netconf-client.js` + `junos-api.js`, migration `20260712000000_multi_vendor_phase0`
- Frontend: `src/models/vendors.js`, `src/components/settings/CloudIntegrations.vue`, vendor/platform/integration selectors in `DevicesView.vue`

**Full design & phased roadmap:** `docs/MULTI_VENDOR_ROADMAP.md`

---

### 6. Multi-tenancy Support
**Priority**: Low
**Status**: Not Started

Support for multiple organizations/customers:
- Tenant isolation
- Per-tenant API credentials
- Role-based access control per tenant
- Tenant-specific dashboards and reports

---

### 7. Mobile Application
**Priority**: Low
**Status**: Not Started

The web app has a phone layout (2026-10-26): pages fit a 360–414px screen without horizontal scrolling, tables stack into label/value cards, wide dialogs go full screen. The canvas pages (Network Map, automation builder) are usable on a phone but not designed for it. The shared phone rules and opt-in classes are in `frontend/src/assets/styles/responsive.scss`; wide tables keep their key columns with `frontend/src/composables/usePhoneColumns.js`.

Native mobile apps for iOS/Android:
- Real-time device monitoring
- Push notifications for alerts
- Quick actions (reboot, test connectivity)
- Offline mode with cached data

---

### 8. API Rate Limiting & Throttling Dashboard
**Priority**: Low
**Status**: 🟡 Per-integration view (System Status → Cloud integrations) shipped in `v0.9.1-beta.4` (2026-12-02; built 2026-11-30 on `feat/cloud-api-health`)

Why: the "Home Network" Central integration's sync, status refresh and alarm poll failed with 429s for days (2026-11-18 to 11-30). The 429 replies carry `x-ratelimit-limit: 1700`, `x-ratelimit-remaining: 0` and an `x-ratelimit-reset` that counts down to the same minute every hour: New Central reports a quota of **1700 requests per hour**, beside the documented **10 per second**. NetHelper sent that integration about 40 calls an hour (~960 a day, the same on good and bad days, peak 6 per second), and "Buck Lab", same code and volume, never got a 429. On 2026-12-01 the quota read 0 within 6–16 minutes of every reset after 1–3 NetHelper calls, with one credential on the workspace and Central's API Gateway page showing 288 requests in 24 h; at 15:40 UTC one API answered "0 left" and another 200 in the same second. The cause is on HPE's side (support ticket opened 2026-12-01; the evidence is kept outside the repo). NetHelper made it worse in two ways, both fixed: jobs that start together on a 5-minute tick fetched 3–4 tokens in the same millisecond (the token endpoint's 10/s limit answered 429), and every 429 was retried after 2 s although the quota reset 15+ minutes later.

Built:
- **Call ledger** (`services/cloud-providers/api-stats.js`, in memory, single instance): `BaseCloudProvider.sendRateLimited(send, { context })` records every attempt per integration (outcome ok / rate-limited / error, latency, context such as `device_list`, `alarms`, `port_clients`, `token`) in minute buckets for an hour, plus the quota the last reply reported (`x-ratelimit-*` or `ratelimit-*`), last success and last error.
- **No retry on a far-off reset**: a 429 without `Retry-After` takes its wait from `x-ratelimit-reset` once remaining is 0; a wait over 60 s is not retried (the next scheduled run tries again). A quota *hold* (failing every call until the reset) was built and removed the same day (2026-12-01): Central refused one API and answered another in the same second, so holding blocked calls that would have worked.
- **Shared token request**: Central's `getAccessToken()` shares one in-flight request per integration.
- **System Status → Cloud integrations** (`slow.cloudIntegrations`): per integration the health verdict (`cloud-providers/integration-health.js`: failing / rate-limited / degraded / idle / ok / inactive), calls per minute, the last hour's calls by context, the cloud's quota with its reset, last success/error, last status refresh, owned devices, the open `sync.failed` alert and the event stream; a note when the quota's use is far above NetHelper's own calls (the cloud counts requests NetHelper didn't send).

- **Last sync per integration** (2026-12-01): stored on `CloudStatusCheck` (time, success/failed, error, devices listed, last success) by every sync; Settings → Credentials shows it first on each integration's card with the connection test under it, and System Status shows it on the integration's panel.

Still open: persisted history (the ledger starts over on restart), spreading the 5-minute jobs so they don't all start on the same second, Mist's quota (it sends no rate-limit headers; 5000/h per token is documented).

---

### 9. Device Grouping & Tagging Enhancements
**Priority**: Medium
**Status**: Not Started (flat device groups with a UI shipped 2026-10-23, #26; the items below go beyond them)

Advanced device organization:
- Custom tags and labels
- Hierarchical grouping (region > site > building > floor)
- Bulk operations on groups
- Group-based access control

---

### 10. Compliance & drift engine (with audit reporting)
**Priority**: High
**Status**: Not Started. **Target: 0.9.4 or later** (decided 2026-11-12). Read-only, so it needs no device writes; it comes after restore (item 20) so a violation can later offer "restore the baseline".

Check stored configs against what they should be, and say when a device moves away from it. Builds on data NetHelper already has: versioned backups (`cli` text and `structured` JSON per device), change detection, the Configuration Change trigger, alerts, notification channels and the Activity feed.

Design to settle first (plan before code):
- **Rule model.** Per platform, over both artifact kinds: required/forbidden lines or patterns for CLI text (with `cleanConfig`-stable text, ignoring volatile lines), path/value checks for structured JSON. A rule set applies to devices by group, vendor or platform. Secrets in configs are already redacted or fingerprinted; evaluation must never log matched secret text.
- **Baselines and drift.** A device's baseline is a chosen backup or a golden template; drift is the diff from it (reuse the unified diff), and acknowledging a deliberate change moves the baseline.
- **Outputs.** A compliance state per device (compliant / violating / unknown, never a guess when no backup exists), a fleet view with filters, an alert rule (`config.noncompliant`, a condition cleared when fixed, via `alertService.raise`/`clear`), Activity entries, notification channels, and an automation condition node.
- **Evaluation.** Runs when a backup finds a change (the existing `changed` event) and on a schedule; never contacts devices.
- **Reports.** Exportable per device and fleet-wide (CSV/JSON).
- **Audit log** (kept from the old item): user-action logging, API credential access logs, retention policies. `AuditLog` exists; widen coverage and add a viewer and export.

Open questions: a rule language that works for both CLI text and JSON without becoming a scripting language; where templates live (database vs. Git mirror); whether Meraki-style settings snapshots are in scope.

---

### 11. Built-in UI Themes
**Priority**: Low
**Status**: ✅ Shipped in `v0.9.0-beta.1` (2026-10-20): Light, Dark and Classic (circa-2010 admin portal) themes, a theme menu, and the choice saved per browser

Built-in themes only. Users can't define their own. Palettes are in `frontend/src/plugins/themes.js`, component defaults in `plugins/theme-defaults.js`, and `tests/unit/theme.spec.js` holds foreground text to 4.5:1.
- Done: theme tokens instead of hardcoded colors across the automations builder; vue-flow CSS imported and themed; Dark primary changed to `#2D6A00`.
- Done (2026-10-19):
  - The last hardcoded colors are gone. The login and 404 backgrounds are primary gradients, the dashboard status chart reads the current theme's colors (Chart.js can't use CSS variables), and the device raw-data block uses theme tokens. The unused `src/style.css` was deleted.
  - Dark's green was too dark to read as a foreground (`#2D6A00` is 2.8:1 on `#121212`). A new `primary-text` theme color fixes this. It is Dark `#5CAB2A` (6.5:1), and the same as primary in Light and Classic. `.text-primary` (text, icons, text/outlined/tonal buttons and chips) and the primary borders and outlines use it, while fills keep primary, which is 6.6:1 against white text.
- Done (2026-10-25): foreground contrast. `primary-text` is now Light `#9E4F00` and Classic `#2D5C8A`, and a new `warning-text` (Light `#8C5A00`, Classic `#7A4E00`, Dark = warning) backs `.text-warning`, so tonal warning alerts are no longer yellow on pale yellow (1.6:1 in Light). `tests/unit/theme.spec.js` holds both to 4.5:1 on the surface, the page and inside a tonal tint. The maintainer's choice: Light's `#FF8300` stays as the brand fill with white text on it (2.5:1, kept deliberately in the app bar and filled buttons). Same day, from the maintainer's review: the dashboard tiles (`StatsCard`, cards filled with primary/success/error/warning) drew the page's text color, the trend in its own status color, and View Details in the fill color, unreadable in Classic and on Dark's light fills; they now take black or white from `utils/contrast.js` `readableOn(fill)`, checked per theme and fill in `theme.spec.js`.
- Open questions:
  - Per-user (server-side) theme preference only if users ask.

---

### 12. Scale-out (larger fleets, multiple backend instances)
**Priority**: High
**Status**: Not Started (planned 2026-10-22). **Target: 1.0.0 or later** (decided 2026-11-12); start when a concrete fleet-size need appears, since nothing user-visible ships until multi-instance readiness is done.
**Estimated effort**: Large (phased; each work item below ships on its own)

**Targets**: thousands of switches and APs, 10,000s of connected network clients (end-user devices on the managed network), and at most 100–200 signed-in NetHelper users, usually far fewer. NetHelper stores no wireless clients (the on-demand address lookup reads them); wired clients on switch ports are stored by Port Identity (item 19), bounded by ports because uplinks and AP ports keep only a count.

**Architecture decision**: keep nginx (or a load balancer/ingress) in front of Express. Express could serve the SPA (hashed, immutable-cached assets are not a load problem), but nginx does TLS and slow-client buffering, and becomes the load balancer once there is more than one backend (WebSocket upgrade, sticky sessions).

**Work items**, in priority order:
1. **Multi-instance readiness** (the blocker). Several parts hold single-instance state in memory: the live monitor (`live/state-monitor.service.js`), alert settle timers (`alert.service.js`), cloud event streams (`cloud/cloud-stream.service.js`), the API rate-limit store (`middleware/rate-limit.js`, express-rate-limit's default MemoryStore), the System Status sampler (`system-status.service.js`, item 13: each instance would report only itself), and Socket.io (no adapter, so an emit reaches only that instance's clients). Needs `@socket.io/redis-adapter`, a Redis rate-limit store, leader election or sharding (a Redis lock) for the monitor, streams and alert timers, and sticky sessions in nginx.
2. **Ping monitor throughput** (`ping-monitor.service.js`). ✅ First pass 2026-11-12: a pool of 20 instead of lockstep batches, a 2 s timeout (was 5 s), and a single attempt for a device already offline (others keep 3). Before it, one silent device held its whole batch for about 17 s (3 attempts × 5 s plus the waits), measured as an 18 s sweep for 24 devices with 10 silent, so a 60 s cycle held only about 60–70 devices in the worst case. ⏳ Still one `ping` process per check; a raw-ICMP/fping-style sweep is the next step if fleets pass a few thousand.
3. **API / worker split**: Bull processors run in the API process, on the event loop that answers HTTP. Add a worker entrypoint (e.g. `WORKER_ROLE=api|worker|all`, default `all`) so jobs scale separately; the queues are already shared through Redis.
4. **Per-device job distribution**: a config backup run handles one device at a time (the run loop in `config-backup.service.js`); give it a concurrency setting like `TOPOLOGY_CONCURRENCY`. Live monitoring is capped at `LIVE_MAX_CONNECTIONS` (200) per process; spread it across workers once item 1 exists.
5. **Socket fan-out** (Low at ≤200 sessions): `device:status:update` and `device:event` are global broadcasts. Scope them to subscribed clients only if large fleets make them noisy.

#### Current limits (estimated from code defaults, not load-tested)
Replace an estimate with a measured value when one exists.

| Area | Practical limit today | Why | Tunable |
|---|---|---|---|
| Backend instances | **1** | In-memory state (item 1) | — |
| Ping monitoring (60 s cycle; network gear and watched devices share the sweep) | **~600 devices** if every one is offline (20 at a time × 2 s) at the normal rules, ~2,400 once the sweep loosens them (item 22); several thousand when most answer. A device that has just stopped answering costs about 8 s of one slot for its first three sweeps at the normal rules | Pool of 20; one `ping` process per check | `PING_MONITOR_BATCH_SIZE`, `PING_MONITOR_TIMEOUT`, `PING_MONITOR_INTERVAL` |
| Config backup run | **~1,000–2,000 devices** in a 6 h window, at ~10–20 s per device | One device at a time | none yet (item 4) |
| Live monitoring | **200 devices** | Hard cap; one WebSocket per device, one process | `LIVE_MAX_CONNECTIONS` |
| Topology collection | thousands per 6 h cycle | 4 devices in parallel; cloud neighbors read in bulk per integration | `TOPOLOGY_CONCURRENCY` (max 32), `TOPOLOGY_INTERVAL` |
| Central client list (address lookup, Port Identity) | **20,000 clients** | Walks the whole client list sequentially, 20 pages × 1000; past the cap a warning is logged and the rest are missed | code constant (`aruba-central.provider.js` `CLIENT_MAX_PAGES`) |
| Port Identity collection | thousands of switches per 30 min | 4 switches in parallel, one session each (four GETs on AOS-CX, six RPCs on Junos, one SSH login with about seven `show` commands on AOS-S and IOS; an SSH read is the slowest, a few seconds); one client-list read per cloud integration per run | `PORT_CLIENT_CONCURRENCY` (max 32), the interval in Settings → Data collection (`PORT_CLIENT_INTERVAL`) |
| Mist address lookup | no client-count limit | IP-filtered searches (`limit: 20`) | — |
| Mist API budget | 5,000 requests/hour per org | The status refresh is one paged read (1000 per page) every 5 min; per-device calls (config backups) count against the budget | `CLOUD_STATUS_INTERVAL`, `CLOUD_SYNC_INTERVAL` |
| Mist list pagination | 100,000 items per list | 100 pages × 1000, then a logged warning | code constant (`mist.provider.js`) |
| Discovery sweep | /16 accepted, but a /16 likely exceeds the nmap timeout; ~/20 is practical | nmap `-sn -T4`, one scan at a time | `DISCOVERY_SCAN_TIMEOUT` |
| Network Map | a few hundred nodes per view | vue-flow + dagre render every node | the map's site filter |
| Full-inventory pickers | ~5,000 devices | `devicesStore.ensureAllDevices()` loads every row; the device table itself is server-paginated | — |
| Signed-in users | 100–200 is fine | Stateless JWTs; 1000 requests per 15 min per user | `RATE_LIMIT_MAX_REQUESTS` |
| Database connections | Prisma's default pool (CPUs × 2 + 1) | Can contend under heavy job load; `system.db-connections` alerts at 85% of the server's `max_connections` (item 23) | `connection_limit` in `DATABASE_URL` |
| Sessions on one device | **2 short-lived sessions at a time** per device, across backups, topology, port clients and polls (item 23) | A switch takes few logins (AOS-CX: 6 per user) | `DEVICE_SESSION_LIMIT` |

---

## 🎯 How to Use This File

### Adding New Items
When adding new long-term TODO items, include:
- Clear title and description
- Priority (Low, Medium, High, Critical)
- Status (Not Started, In Progress, On Hold, Completed)
- Estimated effort
- Benefits and use cases
- Technical requirements (if known)
- Prerequisites
- Related files/documentation

### Moving Items to Active Development
When an item is ready to be worked on:
1. Update status to "In Progress"
2. Create detailed implementation plan
3. Break down into smaller tasks
4. Add to sprint/project board
5. Assign owner

### Archiving Completed Items
When an item is completed:
1. Update status to "Completed"
2. Add completion date
3. Move to "Completed" section at bottom of file
4. Link to relevant PRs/commits

---

### 13. System Status page
**Priority**: Medium
**Status**: ✅ Shipped 2026-10-22 in `v0.9.0-beta.3`

Admin-only page at `/system`, opened from the version indicator at the right of the status bar (and the Admin nav). `services/system-status.service.js` samples every `SYSTEM_SAMPLE_INTERVAL_MS` (5 s) and keeps the last hour in memory: process CPU/memory, event-loop lag, API requests per interval (`middleware/request-metrics.js`: counts by status class, p50/p95 latency), sockets and signed-in users, and every Bull queue's waiting/active/delayed/failed counts plus jobs finished per interval. At most once a minute, and only while someone watches: Postgres size, connections and largest tables, Redis INFO, free disk for the backup and log directories, backup storage totals, usage counts (devices by status and vendor, users by role, alerts, last 24 h runs/backups/events), repeatable-job next runs, and the live monitor / live view / cloud stream / alert-settle state. Live over the `system:status` socket room; HTTP polling when the socket is down. A failing source shows its error and the others still report.

**Deferred**:
- Persisted history (survive restarts, longer than an hour).
- Per-route latency and slowest endpoints.
- Alert rules on the same signals (queue backlog, failed jobs, memory, disk free, event-loop lag).
- Aggregation across instances (item 12).
- ~~Cloud API budget use per integration~~: the Cloud integrations card, item 8 (2026-11-30).

---

### 14. Activity feed (fleet-wide device activity)
**Priority**: Medium
**Status**: ✅ Merged to `master` 2026-10-23 (`eef1049`), shipped in `v0.9.0-beta.4` (2026-10-24). Cloud alarms joined it as a category on 2026-10-23 (item 2a).

A rolling feed of what happened to the managed devices, at `/activity` (nav item) and in the dashboard's Recent Activity card (which used to be just the loaded table page sorted by `lastSeen`). Separate from the status bar, which is about NetHelper itself. `GET /api/v1/activity` (`services/activity.service.js`, any signed-in role, read-only) merges rows other services already write: `DeviceEvent` status changes (ping/cloud) and restarts, `ConfigBackup` successes that found a change, and device alerts opened/resolved. Noise control: a device's first ping/cloud state (no `data.previous`) is a History starting point, not news; a device's first successful backup is a capture, not a change; the ping/cloud offline alert rules are left out (their status events say it) and so are resolutions by merge; port link/PoE/live-monitor events are a separate `port` category, off by default; repeats of one kind on one device/port within 10 minutes fold into one "flapping" item with a count. Filters: categories, vendor, device (kept in the URL); paging by `before`. The page refetches its newest items a few seconds after a relevant `device:event`, `backup:completed` (with changes) or `alert:*`.

**Deferred**:
- Device-group and free-text filters. (The device page's Activity button, opening the feed filtered to the device, shipped 2026-10-25.)
- Sync results (devices adopted, possible duplicates, devices that left a cloud) and discovery imports as feed items: they aren't stored per device today.
- Folding spans one page only: a flap split across a page boundary shows as two items.
- Per-port noise rules (e.g. show uplink ports only) once ports carry a role.

---

### 15. Devices page: saved filters and a remembered view
**Priority**: Medium
**Status**: ✅ Shipped in `v0.9.0-beta.8` (2026-11-04)

**Saved filters.** Named views on the Devices table, opened from its "Saved filters" menu. Each holds the filters, search and sort; it never holds the page or page size. They are stored on the server per user (`SavedDeviceFilter`, `/api/v1/devices/saved-filters`), private and deleted with the user, at most 50 each. Every role, viewers included, manages its own. Saving under an existing name replaces that filter. A changed list offers "Update" for the filter last picked. A saved filter naming a deleted group or credential applies the rest and says so.

**The remembered view.** The whole view is in the URL (`status type location platform credential group q sort page per`; `?status=` and `?group=` links still work), and the last one is kept per user in the browser (`localStorage` `nethelper.devicesView.<userId>`, kept through an auth-failure clear). Opening a bare `/devices`, from the nav item or by coming back from a device, therefore shows the same filters, page and page size. Clear Filters resets it. A remembered page past the end goes to the last page.

**Deferred**:
- Filters shared with the whole team (a "share" flag; per-user only today).
- A default saved filter per user (the remembered view covers most of it).
- Saved views on other tables (backups, alerts, activity).

---

### 16. Application backup (NetHelper itself)
**Priority**: High
**Status**: Phase 1 shipped in `v0.9.0-beta.8` (2026-11-04); SFTP copies and the overdue alert shipped in `v0.9.1-beta.2`

**Phase 1, local archives** (`services/app-backup.service.js`, Settings → App Backup, admin only). One archive per run in `APP_BACKUP_PATH`: a manifest (versions, newest migration, checksums, an `ENCRYPTION_KEY` fingerprint), `pg_dump -Fc` of the app's schema, the flat config-backup store, optionally the Git mirror repo, the mirror's known_hosts. Made with the system `tar` (like `git`/`nmap`) and read back before it counts. Scheduled by cron (one Bull repeatable job on queue `app-backup`) or Run now; retention by count and age. Optional passphrase encryption (AES-256-GCM, scrypt; `utils/archive-crypto.js`, no dependency); only an encrypted archive may carry `ENCRYPTION_KEY`. Leaving out history leaves out the rows of `DeviceEvent`, `CloudAlarm`, `AuditLog`, `Execution`, `TopologyChange`, `AppBackupRun`. A failure raises `app-backup.failed`. Restore is a CLI (`npm run app:restore`, `nethelper-admin restore`, `docker compose run`) with the service stopped: it checks the archive, then drops and reloads the schema in one `psql --single-transaction` (a failure leaves the database as it was) and moves stored file paths when the folders differ. Models `AppBackupConfig`, `AppBackupRun` (migration `20261104180000_app_backup`).

- ✅ **SFTP destination** (built 2026-11-11, before the Git one; `services/app-backup-remote.js` over `ssh2`): after each run, every archive kept locally that the server lacks is uploaded (`.partial`, size check, rename) with its `.json` sidecar, then the retention settings are applied to the remote's archive names only. Password or private-key login (secrets field-encrypted), host key pinned on first use (`sftpHostKey`, cleared when the host or port changes, or by Forget), encrypted archives only. A failed copy keeps the run a success, records `AppBackupRun.remoteStatus`/`remoteError` and raises `app-backup.upload-failed`. Settings → App Backup: Save and test connection (`POST /app-backups/remote/test`: writes and removes a probe file). Migration `20261111200000_app_backup_sftp`.
- ✅ **"App backup overdue" alert** (built 2026-11-11): `app-backup.overdue` when the schedule is on and no run has succeeded since the cron time two firings back (`overdueSince()`), counted from `AppBackupConfig.scheduleChangedAt` so turning the schedule on doesn't alert at once. Checked every 10 minutes on an in-process timer, not a Bull job, so it notices a schedule that stopped firing; cleared by a success or by turning the schedule off.

**Next**:
- ⏳ **A Git remote destination** (encryption required). It reuses the config mirror's URL validation, SSH command and known_hosts. To settle first: encrypted archives don't delta-compress and history is never rewritten, so every push adds a full archive to the remote for good (GitHub refuses files over 100 MB). Options: push less often than local runs, one deletable branch per month, or a plain-SQL dump that deltas well under the config mirror's trust model.
- A mounted network share in `APP_BACKUP_PATH` still covers NFS/SMB.
- ⏳ Restore straight from the SFTP copy (today: fetch the archive back into `APP_BACKUP_PATH`, then restore).
- ⏳ Restore from the UI (deliberately left out: the app would have to replace its own database while running).
- ⏳ Large downloads go through the browser as a blob; a streamed download link would suit multi-GB archives.

---

### 17. Device page: boot images (Image Information card)
**Priority**: Medium
**Status**: ✅ Shipped in `v0.9.0-beta.8` (2026-11-04)

The primary/secondary partitions, the default image and the booted image used to exist only in a live poll's reply on the Firmware Status page. Firmware and system polls now store them on the device (`Device.firmwareImages`, migration `20261104220000_device_firmware_images`; `utils/firmware-images.js`), and the device page's **Image Information** card lists both partitions with their versions and Booted/Default chips. It warns when the next reboot would load a different version (the default points at the other partition, or new firmware was copied into the booted one). The page's on-load system poll reads `/firmware` in the same CX session, so an operator opening the page refreshes it at no extra session cost; the card's Refresh runs a firmware poll. Polls on every transport now also write `Device.firmwareVersion`, which only cloud sync did before, so direct devices show up in the Firmware page's Recorded versions. Found on the way: AOS-CX reports the running version as `current_version` (live capture `aos-cx-live/firmware.json`); the poller read a `current_image` that doesn't exist, so the Firmware page's "Current" column was always empty. It is now "Running Version".

**Deferred**:
- Partitions on other platforms: AOS-S `show flash` over SSH (only a direct AOS-S), Junos dual-root `show system snapshot` over NETCONF. Both need first contact before a parser ships.
- Refreshing images on a schedule (e.g. with config backups, which already open a CX session); today they are as fresh as the last poll.
- A Firmware page column or filter for "next reboot changes version" across the fleet.

---

### 18. Update notice and one-command upgrade

**Status**: ✅ Built 2026-11-11 on `feat/upgrade-command`. Not yet run on a real host (see "Waiting on the maintainer").

**Decision (2026-11-11)**: no in-app "Update" button. Replacing the running install needs root on the host (the Docker socket, or a root helper started from the web UI), and it would fail exactly when there is no UI left to report it. The app only says a release is out; the upgrade is one command on the host.

**What exists**:
- `update-check.service.js`: one anonymous GET of the public GitHub release list a minute after start and daily (`UPDATE_CHECK_ENABLED`), kept in memory; a pre-release is offered only to an install running one. Admin-only `GET /system/update` and `POST /system/update/check` (at most one request a minute).
- UI: a marker on the status bar's version indicator and an Updates card on System Status (`stores/updateCheck.js`, `components/system/UpdateStatusCard.vue`) with the release link and the commands. Release notes are linked, never rendered.
- `deploy/install.sh --upgrade` and `nethelper-admin upgrade`, sharing `deploy/upgrade-lib.sh`: fetch + checksum next to the tree, application backup (`backend/scripts/app-backup.js`, trigger `upgrade`), swap (old tree kept as `<tree>.previous`), start, wait for healthy; on failure, the way back, including whether the release added migrations. Run by the release being replaced, so the part before the swap is kept small and the new tree's scripts do the rest.

Safeguards added in the 0.9.1 release review (2026-12-07): a swap that fails restarts the bare-metal service; a release that didn't come up healthy leaves `<tree>/.nethelper-upgrade-unhealthy`, and the next upgrade is refused until it is gone, so `<tree>.previous` (the last version that worked) is never replaced by a broken one; the unpacked tree loses group/other write; a redirect can't downgrade the download to http; a tarball path with `..` is refused; the bare-metal health check reads quoted, `::` and IPv6 `BIND_ADDRESS` values. A release older than the install is refused only when it lacks migrations the install has (`docs/OPERATIONS.md` said "always" until then).

**Deferred**:
- Automatic rollback (needs a restore when migrations ran; today it is printed, not done).
- Signed releases (the checksum guards the download's integrity; authenticity rests on HTTPS to GitHub).
- A git checkout (`git pull` stays manual) and an in-place upgrade of the copied systemd unit / nginx files (listed, never overwritten).

---

### 19. Port Identity (what is plugged into each switch port)
**Priority**: High
**Status**: ✅ Phase 1 merged 2026-11-12 for `0.9.1-beta.2` (developed on `wip/port-identity` from 2026-11-09). ✅ Junos/AOS-S/IOS readers, PoE, DHCP snooping IPs and the Settings toggle built 2026-11-12 on `feat/port-identity-phase2`, ✅ shipped in `v0.9.1-beta.3` (2026-11-29); the opt-in SSH client reads of a cloud-managed switch and the Junos NETCONF-off fallback came from the 2026-11-29 hands-on run. Architecture, aging rules and live findings: `MULTI_VENDOR_ROADMAP.md` §8g; AOS-CX table facts: `docs/hardware/AOS_CX_NOTES.md`.

**What exists**:
- Data model: `PortNote` + `PortNoteRevision` (the user's label/location/owner/notes/kind/expected MAC, every save a revision), `PortClient` (wired-client sightings with aging), `PortReadState` (per device and source). Migrations `20261112120000_port_identity`, `20261112130000_port_client_identity`, `20261112140000_port_read_state_created`. Note: this reverses item 12's "NetHelper stores no network clients" for **wired** clients on switch ports, including the 802.1X user names and hostnames the clouds report.
- Collector (`services/ports/`, Bull queue `port-clients`, every 30 min by default; on/off and interval in Settings → Data collection, `PORT_CLIENTS_ENABLED=false` is a hard off): each switch's own MAC/ARP/interface/PoE tables in one session (`client-readers.js`: AOS-CX REST, Junos NETCONF with the SSH CLI behind it, AOS-S and IOS over SSH), Central and Mist wired clients (one read per integration per run), fleet-wide ARP and DHCP snooping bindings, port classes, moves, link-down from `device:event`.
- API under `/devices`: `GET /ports/search`, `GET /:id/ports`, `GET /:id/ports/:port`, operator+ `PUT|DELETE /:id/ports/:port/note` and `POST /:id/ports/read`. Socket events `ports:updated`, `ports:collected`.
- UI: device page **Ports** tab (switches), note dialog with evidence and history, labels on the Live and Neighbors tabs, **Where is…** search on the Devices page.

- **Vendor names** (2026-11-12, in beta.2): a bundled table of the IEEE registry's MA-L/MA-M/MA-S listings (`backend/src/data/oui.tsv`, ~54k prefixes, prefix + shortened name only; `utils/oui.js`, longest prefix; regenerated by `npm run oui:update`, a release step in `CONTRIBUTING.md`). `discovery.lookupVendor()` is curated label, then IEEE, so discovery, the address lookup and Port Identity all use it. The registry vendor wins over a cloud's manufacturer, which only fills an unknown prefix (the cloud's guess stays in `profile`). Licensing checked 2026-11-12: IEEE does not assert copyright in the public listing or restrict its distribution (statement quoted in Debian's `ieee-data` copyright file; Debian ships it in `main`; Wireshark and systemd bundle the same data); IEEE asks users to fetch it from IEEE and refresh it, which the script does. Credited in `README.md`.
- **Read failures under the right source** (2026-11-12, in beta.2): each source records its own `PortReadState` row; an untried source (no IP/credential) is a note from `clientSourcePlan()` (`services/ports/client-sources.js`), returned as `sources` by the Ports view, never a stored error; never-successful rows of an untried source are deleted. The Ports tab says when a platform has no reader or a source needs configuring, and "Read now" is hidden there and refused (400) by the API.

**Built 2026-11-12** (`feat/port-identity-phase2`), ✅ shipped in `v0.9.1-beta.3`:
- **Readers for Junos, AOS-S and IOS**, one session per switch per run, over the transports those platforms already use (decided against SNMP and the AOS-S REST API: both need per-switch setup). Junos: six NETCONF RPCs; when NETCONF is off, the same tables from the CLI with `| display xml`, read by the same parser. AOS-S and IOS: one SSH login with the `show` commands in the profile's `clients` list. The MAC table is required; ARP, interfaces, LAGs, PoE and DHCP snooping are best effort. A cloud-managed switch is never read over SSH, so AOS-S under Central stays cloud-only and a Mist EX is read over NETCONF, then Mist. A failed direct read is not retried over the next transport (only "NETCONF is off" falls through). `PortReadState.source` gained `ssh`.
- **On hardware**: AOS-S (2930F, operator login) and Junos (EX4000, read-only class; NETCONF and the SSH fallback) were captured and read through the collector. **IOS is spec-derived**: the 3560E could not be reached (see "Waiting on the maintainer"). Facts: `docs/hardware/AOS_S_NOTES.md`, `JUNOS_NOTES.md`, `IOS_NOTES.md`.
- **PoE per port** in `PortReadState.portSummary[port].poe` (`{ status, pdClass, powerW }`, stored only for a port that is delivering or faulted), shown as a chip on the Ports tab. All four direct platforms.
- **DHCP snooping bindings** as an IP source after ARP (sighting source `dhcp-snooping`), for sites whose router isn't managed here.
- **Settings → Data collection** (admin): single-row `PortClientConfig` (`enabled`, `intervalMs`; migration `20261112150000_port_client_config`), `GET`/`PUT /settings/port-clients`, `services/ports/port-client-config.service.js` `syncSchedule()` (the one repeatable job). While off: no scheduled job, "Read now" refused (400), the Ports view carries `collection: { enabled, reason }`. `DELETE /settings/port-clients/clients` deletes every sighting and read state, keeps notes and revisions, and emits `ports:updated` with `deviceId: null`.
- Fixed on the way: a cloud's read error stayed on a switch's row after the cloud answered again.

**Known limits**:
- The IOS reader has not met a switch. LAG members, a port delivering PoE and DHCP snooping rows have not been seen on any of the three new platforms (the lab switches had none).
- An SSH platform is signed in to once per interval, which shows in its logs and AAA accounting. The interval is the only control.
- Junos and IOS ports have no untagged VLAN in the read (Junos terse and a trunk on IOS don't give one), so a MAC learned in several VLANs keeps the lowest.
- Central's client list stops at 20,000 clients (logged). For a switch only Central can see (AOS-S under Central), a client past the cut is missed and then aged out.
- Aging has run on real data for two days only (one link-down, one omitted); a client moved by hand hasn't been seen.

**Later**:
- Labels on the Network Map (edge tooltips, node drawer).
- The Settings **Data collection** tab also taking the Network Map collector's on/off and interval (today `TOPOLOGY_ENABLED` / `TOPOLOGY_INTERVAL` only).
- 802.1X / MAC-auth sessions read from directly managed switches (`show authentication sessions`, `show port-access clients`, `show dot1x interface`), for the user name the clouds give today.
- Phase 1.5: alert rules for an unexpected or missing pinned client; an Activity category.
- Phase 2 (design first): push a note's label to the port description (AOS-CX REST, Mist, Junos/AOS-S/IOS direct); NetHelper's first write to devices.
- Whether viewers should see 802.1X user names (today every role does).

### 20. Config restore & rollback
**Priority**: High
**Status**: Not Started. **Target: 0.9.3 or later** (decided 2026-11-12). The first write path in NetHelper, so the largest blast radius; plan and review before code. Architecture direction: `MULTI_VENDOR_ROADMAP.md` §8b "Restore".

Makes backups actionable: put a stored config back on a device, safely. Scope for the first release: **direct-managed AOS-CX (REST) and Junos (NETCONF)** only, the two transports where the apply is atomic with rollback.

**Safety model** (every item is a requirement, not a nicety):
- **Preview first.** A restore shows the diff between the device's current config (read fresh, not the last backup) and the chosen backup, and nothing is sent until it is confirmed.
- **Pre-restore backup**, taken and verified before any write; a restore refuses to start without it.
- **Atomic with a way back.** Junos: `load-configuration` then `commit confirmed <minutes>`, and an explicit confirm after NetHelper re-checks reachability. AOS-CX: a checkpoint before `PUT /fullconfigs/running-config`, rolled back if the device stops answering. If the device can't be reached afterward, the timer or rollback does the recovery, not NetHelper.
- **Lockout protection.** Refuse a config that would drop the management address, the credential's account or the transport NetHelper uses, where that can be detected; otherwise rely on the timer.
- **Admin-only**, an `AuditLog` entry per attempt (who, device, backup, result), a Restore Execution row, `backup`-style events over Socket.io, and an alert on a failed or rolled-back restore.
- **Hard refusals**: `managementMode === 'cloud'` or `cloudManaged`; a platform without an atomic apply (AOS-S, IOS over SSH paste) until a safe mechanism is designed. Cisco IOS `configure replace` (with a `reload in` fallback) and AOS-S are candidates for a later phase, each needing hardware proof.
- **Never restore a redacted artifact.** Cloud-scope bundles carry fingerprints in place of secrets and are not restorable; a device backup that lacks secrets (Junos hides some hierarchies, recorded in `ConfigBackup.warning`) is refused or restored only with the omission shown in the preview.

**Phases**: (1) restore preview/diff and the pre-restore backup, no write; (2) Junos NETCONF apply with confirmed commit; (3) AOS-CX REST apply with checkpoint; (4) automation node ("Restore Config", approval step) and the compliance engine's "restore baseline" (item 10); (5) later: IOS, AOS-S, and cloud writes.

**Cloud writes** (Central profiles, Mist templates) stay **deferred**, not rejected (decided 2026-11-12): revisit only once restore has run on devices without incident and there are guardrails of equal strength (preview, backup of the cloud object, scope limits, audit, an undo). They are a separate feature from restoring a device backup.

**Testing**: destructive tests on the maintainer's lab devices of every type (AOS-CX 6200F/6300F, Junos lab gear, the Catalyst 3560E), including: a restore that succeeds, one that loses the management path and must roll back by itself, one interrupted mid-apply, and a refused cloud-managed device. First contact with hardware is expected to change response shapes, so each phase records findings in `docs/hardware/`.

### 21. Watched devices (non-network devices, ping only)
**Priority**: Medium
**Status**: ✅ Phase 1 shipped in `v0.9.1-beta.3` (2026-11-29; built 2026-11-13 on `feat/watched-devices`, merged with `feat/scale-guards`; run against the real network 2026-11-29). Reviewed 2026-11-27 (a device turned into a watched one kept its serial, so the next cloud sync took it back: fixed). Run on an isolated stack 2026-11-27 with 300 watched devices on addresses that never answer: added through the API, offline after 3 sweeps, 120 "Alert when offline" alerts opened and resolved when their addresses answered again, availability 0% then about 75%, the Devices Watched view, device page, Watch dialog, Activity and dashboard at desktop and phone width without console errors or horizontal scroll.

Keeps an eye on things that are not network gear (printers, cameras, IoT devices, servers, firewalls) without turning NetHelper into a monitoring platform: availability over time from the ping monitor, nothing else. Decisions (2026-11-13, with the maintainer):

- **A watched device is a `Device` row** of type `endpoint` with a `category` (`constants/watched-devices.js`: printer, camera, phone, iot, server, firewall, ups, other), not a separate table, so ping, `DeviceEvent`s, the History tab, alerts, groups, Activity, notifications and automation triggers work unchanged.
- **The gate**: `isNetworkGear(device)` (`utils/device-platform.js`). A watched row is forced to vendor `other`, no platform, no credential, no cloud; `resolveTransport` returns nothing for it for every operation, and the model-string platform guess is skipped (a "Lexmark CX725" must never be read as an AOS-CX switch). Left out by type: scheduled backups of "all", topology collection and the map's counts, the same-IP duplicate check, bulk credential assignment, the Firmware Status and backup pickers. A watched device picked by id for a backup is reported as unsupported (`CapabilityError`), not as a failure.
- **UI**: the Devices page's **Network / Watched** switch (`?class=watched`; `GET /devices?class=network|watched`, the summary counts that class). The Watched list is its own simpler table (`WatchedDevicesPanel.vue`: search, status, category, groups, offline alerts). Saved filters and the remembered view stay with the Network table.
- **Entry points** (`WatchDeviceDialog.vue`): Discovery (per host, or many at once, `POST /discovery/watch`), a client on a switch's Ports tab, a Where is… result, or by hand.
- **Port Identity tie-in** (`services/watched-device.service.js`, by MAC, nothing stored): `connectedTo` on `GET /devices/:id` and on the Watched list; `watched` on Ports-view and search client rows.
- **The address follows the MAC**: after each Port Identity collection (present sightings with an IP) and each discovery scan. Only when the MAC has exactly one IP, it differs, and no other device holds it. Event `address.changed`.
- **A MAC from Port Identity** (added 2026-11-27): a watched device without a MAC (a host on another subnet, which a scan sees without one) takes the one MAC a switch sees on its IP right now, unless another device has that MAC: on create and edit, and after each collection (`learnMacs`). A discovery scan fills a routed host's missing MAC the same way (`enrichFromPortClients`), so the Watch dialog's category guess gets the vendor.
- **What it announces** (added 2026-11-27): the Connected to card shows the name, capabilities and port the device gives over LLDP/CDP on its switch port (the sighting's `lldp`, from the topology pass), when it gives any (`models/watched-devices.js` `announcedAs`).
- **Port moves** (added 2026-11-27): each Port Identity collection compares where every watched device was before and after the read; one now live on another switch port gets `connection.moved` (`data.previous` = "Switch port", `from`/`to`), shown in Activity's `watched` category and the device's events, and on the Overview under Connected to ("Moved here from …", linked to the entry) while the device is still on the port it moved to (`GET /devices/:id` `lastMove`, `watched-device.service.js` `lastMove()`; added 2026-11-29). No alert.
- **Addresses behind a router NetHelper didn't read** (added 2026-11-29, for beta.3, from the 2026-11-29 laptop move to JNEX-01): the new address is only in the ARP table of the VLAN's router, here Lab-Core, an AOS-S under Central, which was never read directly (Central doesn't report its ARP table, and Mist had no IP for the client). Three changes: an opt-in per cloud-managed switch, **Also read its own tables over SSH** (`Device.sshClientReads`, Port Identity only, the one exception to never SSHing a cloud-managed device); a Read now that finds a watched device without an address reads every switch once more; and the Overview says when the address on its new port isn't known and why. The first try found two more causes, fixed the same day: Sw-CoreA's stale ARP entry for the laptop's old address (kept up to 30 minutes) won over Lab-Core's live one, because the first IP found for a MAC won; an ARP entry from a switch that still sees the MAC in its MAC table now wins (`fleetAddresses`), and watched devices follow this run's live entries (`liveArp`), so a Read now of the router alone moves the address. The Ports tab also showed the SSH switch as off after saving (the view's device query left the column out). Still open: verify on Lab-Core.
- **Alerts**: rule `device.watched-offline` (warning, settle 300 s, both adjustable per rule), raised only for devices with `alertWhenOffline` (off by default; `POST /devices/watch-alerts` in bulk). A watched device never raises `device.offline`. **Per-device delay** (2026-11-29, for beta.3, after step 5's camera test took the full ~8 min): `Device.alertDelaySeconds` (migration `20261129120000_watched_alert_delay`; `ALERT_DELAYS` 0 / 900 / 3600, null = the rule's settle time) passed by the ping monitor as `alertService.raise(..., { settleSeconds })`; set on the device page's Alerting card, the Watch dialog, and the Watched table's **Alert delay** bulk menu (`watch-alerts` takes `enabled` and/or `alertDelaySeconds`). The 3-missed-sweeps offline check is unchanged, so the floor is about 3 min. No per-category default (the user's choice: per device plus bulk until someone asks). Later, faster still: a `port.link.down` on the watched device's port (live-monitored AOS-CX) could trigger an immediate ping check.
- **Availability**: `device-history.service.js` `availability()` from the stored `ping.*` events (24h/7d/30d: share of known time online, outages, time offline). Time without ping data counts for neither side. No new storage.
- **Same ping sweep** as network gear, no separate setting.
- **Activity**: watched devices' ping and `address.changed` events are their own category, `watched`, **off by default** (like `port`), so many sleepy small devices don't crowd the fleet's feed; a watched device's Activity link turns it on.
- **Reviewed 2026-11-27** (the choices made while building, accepted by the maintainer): the category list, warning / 5 minutes for the rule, the automatic address follow, the separate Activity category (then turned off by default), and the simpler Watched table. The Watched table ships without saved filters, the remembered view, the filter bar or sorting, which is narrower than the "shared filters and saved views" option picked on 2026-11-13; putting it on the Network table's view model is the follow-up below.

Later, if wanted (not started):
- A **TCP port check** as the "alive" probe for a device that drops ICMP (one chosen port per device). The first step toward service checks, so a deliberate decision.
- More **passive enrichment** on the device page: the cloud's client profile and 802.1X user from the sighting, LLDP identity.
- Watched devices on the Network Map as leaves of their switch port; a category filter in Activity; the Watched list on the Network table's view model (saved filters, the remembered view, the filter bar, sorting: the gap left by the 2026-11-27 review); an alert when a watched device moves to another port (the move is recorded since 2026-11-27, not alerted).
- Bulk category edit; import from a CSV.

Ruled out (2026-11-13): SNMP, vendor APIs (firewalls, hypervisors), agents, and latency or other metric graphs. Those are where this becomes a monitoring platform.

---

### 22. Ping monitor: sweep metrics, capacity, adaptive rules

**Status**: ✅ shipped in `v0.9.1-beta.3` (2026-11-29; built 2026-11-13 on `feat/watched-devices`). Run on an isolated stack 2026-11-27 with 300 of 324 devices silent at once (2-vCPU dev VM): the first sweep moved to reduced rules after 2.4 s and fast rules after 13 s and took 27 s; the next sweeps started on fast rules (17 s); every sweep stayed under the 60 s interval and the 8 answering devices stayed online; the System Status card showed the figures. Not exercised: `ping.sweep-overrun` (no sweep ran long) and `ping.capacity` (needs 6 hours). An empty fleet no longer reads as a stopped sweep (review fix).

- **Metrics** (`services/ping-sweep-stats.js`): one record per sweep (duration, share of the interval, late start, answered/missed/already offline, rule level), 24 hours in memory, single instance. Shown on System Status (`subsystems.pingMonitor`, from `pingMonitorService.stats()`), with headroom figures and a device-count trend from `Device.createdAt` (an estimate: same add rate, same offline share).
- **Adaptive rules** (`services/ping-sweep-plan.js`): before every ping the sweep projects whether the devices left fit in 90% of the interval, from the share of first pings unanswered so far (seeded by the last sweep), and takes the mildest of normal / reduced (2 attempts, no gap) / fast (1 attempt, 1 s) / fast+ (up to `PING_MONITOR_MAX_CONCURRENCY`). Devices that answered last sweep go first. Tightens only within a sweep; the offline threshold is untouched. `PING_MONITOR_ADAPTIVE=false` is the old behavior.
- **Alerts**: `ping.sweep-overrun` (3 sweeps in a row over the interval) and `ping.capacity` (6 h median ≥ 70% of the interval, or ≥ 50% of sweeps on loosened rules; clears under 60% and 25%). No alert for loosened rules themselves.
- **Ping off per device** (✅ shipped in `v0.9.1-beta.4` 2026-12-02, migration `device_ping_enabled`): `Device.pingEnabled` (network gear only; watched devices are always pinged). The sweep leaves those devices out and clears each once like a stepped-aside device (no ping result, `device.offline` resolved, `ping.unknown` with `disabled: true`); System Status counts them apart (`devices.turnedOff`). Set on Edit Device or in bulk (`POST /devices/ping`, the Devices page's Ping action). Per site is the bulk action on a location filter; a per-site default for devices added later is not built. Asked for after Meraki first contact: remote cloud devices with no route read "warning" and raised ping alerts.
- **Not done / open**: history is lost on restart (the capacity alert then waits 6 h); the ping variables are still read straight from the environment, not from `config/env.js` or Settings; how Bull spaces sweeps once one outlasts the interval is measured (`lateMs`) but not tested against a real queue; sub-second timeouts were not used because `ping -W` fractions depend on the iputils version.

### 23. Scale guards: what else struggles as the fleet grows

**Status**: ✅ batches 1, 2 and 3 shipped in `v0.9.1-beta.3` (2026-11-29; built 2026-11-13 on `feat/scale-guards`). The Redis-down check passed 2026-11-29: `job.stalled` opened and emailed directly with Redis stopped, and resolved with an email once it was back. Reviewed 2026-11-27; fixed: a hung run blocked its job until restart (now abandoned at the stall threshold, counted on System Status), turning a job off and on mid-run lost the overlap guard, AOS-CX connection tests and identity reads bypassed the device gate, a forced gate slot never shrank back, a cancelled brought-forward reconnect stayed blocked, `live.capacity` counted devices the monitor could never hold.
Run on an isolated stack 2026-11-27 (copy of the dev database, own Redis; 300 silent watched devices, then 120 of them answering again):
- **Digest**: a webhook got 5 `alert.opened` one by one, then one `alert.digest` of 115 a minute later; the 120 resolves came as digests of 3 and 117 (the channel was still in its held window).
- **Batched broadcasts**: 721 status changes reached a socket client as 8 single `device:status:update`s and 74 `device:status:updates` (713 entries, at most 19 per event); the UI applied them (no console errors).
- **Shared summaries**: every one of the 120 `alert:new` broadcasts carried a correct open count (it never went down, 26 to 145).
- **`job.stalled`**: with the stack's Redis frozen, "Ping sweep has stopped running" opened after 10.5 min and resolved 47 s after Redis resumed. Its notification reached the webhook only when Redis was back: delivery goes through the Bull `notification` queue, so the alert that says "check Redis" can't leave while Redis is down (a direct send for the health-watch rules would fix it). **Fixed 2026-11-27**: rules with `deliverDirect` (the six health-watch rules and `app-backup.overdue`; `DIRECT_DELIVERY_RULES` in `constants/alert-rules.js`) are delivered from the process by `notification-channel.service.js` `deliverNow()` (3 attempts, 10 s then 20 s apart, like the queue's), and a digest holding one goes the same way. Not yet re-run with Redis frozen.
- **Upgrade cost**: the `scale_indexes` migration took about 11.5 s on 2M device events (2 vCPU), so "a few seconds per million" holds.
Not exercised at runtime: `job.overrun`, `system.event-loop`, `system.db-connections`, `live.capacity`, the spaced live reconnects (no live monitor on the stack). Batch 1 verified with unit tests, a Bull probe against the dev Redis, the Scheduled work card in a browser, and one alert on a real condition: `system.disk-low` raised when a test database filled the dev VM's disk and cleared when it was dropped. The other five rules have only their unit tests.

A code audit on 2026-11-13 (queues and fan-out, database, in-memory state) after the ping work (item 22). Before it, only the two ping rules and the three app-backup rules were about NetHelper's own health; everything else on System Status was display-only, and the slower half sampled only while an admin had the page open.

**Batch 1 (built): protect and alert**
- **Decrypt cache** (`utils/encryption.js`): every decrypt ran PBKDF2 (100,000 rounds) on the main thread, measured at about 125–150 ms per field on the dev VM, so a four-field credential blocked the event loop for about half a second per device per job. Derived keys are now cached per (master key, salt), 500 entries, least recently used dropped. No format change.
- **Run timing and overlap guard** (`services/run-stats.js`): cloud sync, cloud status refresh, cloud alarm poll, topology, port client collection and each config backup schedule are timed against their interval (24 h in memory), and a scheduled run that would start while the last one of the same job is still going is skipped and counted. Measured on Bull 4 against the dev Redis: one repeatable job on a queue with three named processors ran three copies of itself at once, which is the shape of the `device-sync` and `config-backup` queues. Shown on System Status → Scheduled work (`subsystems.jobs`).
- **Self-health watch** (`services/health-watch.service.js`): once a minute on an in-process timer, six rules: `job.overrun`, `job.stalled` (also covers the ping sweep), `system.disk-low` (config backups, application backups, Git mirror, logs; grouped by filesystem), `system.event-loop`, `system.db-connections`, `live.capacity`. `HEALTH_WATCH_ENABLED=false` turns it off. Thresholds are constants.
- **Bounds on outbound work**: Aruba Central requests now time out (30 s; they had no timeout); its three open-ended paging loops stop at 1000 pages and **fail** the read instead of returning part of it (a cut inventory would make sync release the devices it left out); a 429 from Mist or Central is retried once after `Retry-After` (up to 60 s; 2 s when none is given) (since 2026-11-30 also Central's `x-ratelimit-reset` when the quota is empty; a longer wait holds the integration instead, item 8); `POST /devices/poll` runs 4 devices at a time (was all at once); at most `DEVICE_SESSION_LIMIT` (2) short-lived sessions per device across every job (`utils/device-gate.js`, a guard that lets a caller through after `DEVICE_SESSION_MAX_WAIT_MS`); the scheduled config-backup job has one attempt and keeps 20 failed jobs (it kept every failed job in Redis and re-ran a thrown batch twice).
- **Not covered by `job.stalled`**: config backup schedules (a cron's gaps are uneven) and automation schedules.

**Batch 2 (built 2026-11-13): database.** Measured with `EXPLAIN (ANALYZE)` on a throwaway database seeded with 1M device events (5,000 per busy switch), 100k each of runs, config backups and alerts, 150k port clients and 2,000 devices; the dev database (359 events) is too small to choose anything but a sequential scan. The data was synthetic: the shapes are right, the absolute times are this VM's.
- **Indexes** (migration `20261113180000_scale_indexes`):
  - `DeviceEvent(deviceId, type text_pattern_ops, occurredAt)`. A quiet switch's "last ping state" read walked all 5,000 of its events (67 ms cold, 5,030 pages) and is now one index entry (0.1 ms); watched-device availability for 25 devices went from 117 + 104 ms to 2.5 + 2.3 ms; the History tab's lanes use it too. The operator class is what lets `LIKE 'ping.%'` use the index under a non-C collation (checked with Prisma's prepared, parameterised form). Prisma can't state it for a btree, so `schema.prisma` shows a plain index and the class lives in the migration (no drift either way). The plain `DeviceEvent(type)` index is dropped: nothing reads events by type alone.
  - `Execution(createdAt)`, `ConfigBackup(createdAt)`, `Alert(firstSeenAt)`, `Alert(resolvedAt)`: Run History, the fleet backup list, the Activity feed's backup and alert sources, System Status's 24 h backup count and the daily prunes were each a full scan plus sort (30–75 ms at 100k rows) and are now 0.1–2.5 ms.
  - Creating them locks writes on each table for the build (3.3 s per million device events here); migrations run before the app starts.
- **Not indexed, on the numbers**: `Device.ipAddress`/`type` (0.5 ms at 2,000 devices), `DiscoveredDevice` (retention fixes it instead), and Port Identity's fleet search: three sequential scans, about 0.5 s per search at 150k sightings. Only `pg_trgm` indexes would help, and an extension that may be missing on a bare-metal PostgreSQL would turn an upgrade into a failed migration. Left as is; revisit if a real install reports a slow search.
- **`DeviceEvent` prune**: deletes in batches of 5,000 with the keep-list as one array parameter (was one delete and one bind per kept row). 336k rows went in 68 short statements; the keep-list scan stays (0.4 s per million rows, once a day).
- **Port client prune**: looks only at rows past retention and checks each for a newer sighting on its port, instead of sorting the whole table on every collection run (763 ms → 65 ms with nothing to delete, 190 ms with 17k). Same rows chosen, compared set against set.
- **`availability()`**: with the index the reads are cheap, so Prisma's in-memory `distinct` stays; the per-device `filter` over all events became one grouping pass.
- **Daily housekeeping** (`services/housekeeping.service.js`): a backup, scope backup, automation run or discovery scan still pending/running a day after it began is marked failed (a stuck discovery scan refused every new scan); failed backup rows go after `BACKUP_FAILED_RETENTION_DAYS` (90); discovery scans and their hosts after `DISCOVERY_SCAN_RETENTION_DAYS` (90), the newest finished one kept.
- **Slow queries** (`utils/query-stats.js`, `SLOW_QUERY_MS`, 500): every Prisma query is timed; System Status → PostgreSQL shows the count over the threshold in the last hour and day and the slowest five statements (placeholders, never values). Display only, no alert.
- **Device merge** runs in a 60 s transaction (was Prisma's 5 s default). `connection_limit` and `pool_timeout` are documented in `docs/CONFIGURATION.md`.
- **Not done**: a statement timeout (a global one would also cut the prunes and the app-backup dump short; needs a per-path design); config backups still write a new file every run even when nothing changed.

**Batch 3 (built 2026-11-13): bursts in a mass outage or recovery.**
- **Built: alert summary reads are shared** (`alert.service.js` `summary()`). Every `alert:new`/`alert:updated` carries the summary; at most one groupBy runs, and every caller that asks meanwhile shares the next one, which starts after their write. A burst of N alerts costs a handful of reads instead of N, and no broadcast carries a count from before its own alert (so no memo and no stale badge, unlike the one-second cache first planned).
- **Built: reconnects brought forward are spaced** (`state-monitor.service.js` `reconnectDelay()`): when the ping monitor reports Always-monitored devices answering again, the first reconnects at once and the rest follow 250 ms apart, the boot spacing.
- **Built: one `ports:updated` per switch** that lost clients to a move, not one per client (`port-client.service.js` `applyMoves`).
- **Left as is**: `topology:progress` (one per device read, paced by the reads themselves, not a burst).
- **Built: notification digest** (`notification-channel.service.js` `take()`/`flush()`, always on, no setting; decided 2026-11-13). Per channel, the first 5 notifications in a minute go out one by one; past that the channel holds what arrives, alerts and cloud alarms in the same window, and sends one digest a minute (counts per rule and state, the first 20 titles in the text, a link to `/alerts`) until a minute passes with nothing held. Webhooks get `event: alert.digest` with `total`, `counts` and an `alerts` array (the first 100). An alert that opens and resolves while held is in neither list; a single held notification goes out as itself. Held in memory (single instance): a restart mid-burst drops what was held.
- **Built: batched status broadcasts** (`utils/status-broadcast.js`). A lone change is still `device:status:update` at once; changes that follow within 500 ms go out together as `device:status:updates` (`{ updates: [...] }`, at most 500 per event) from the ping monitor and the cloud status refresh. The frontend (`websocket.service.js` `handleDeviceStatusUpdates`) hands each entry to everything listening for the single event. `device:event` stays one per event (the Live and History tabs key on it); room-scoping it is item 12, work item 5.

**Looked at and left**: the ping sweep's one row write per device per sweep and the hourly sync rewriting every device (within Postgres's reach; watch with the slow-query figure on System Status); whole-fleet responses (`GET /devices` without `limit`, the topology graph) and synchronous VLAN/VXLAN analysis per graph request (a redesign).

---

### 24. Backend logs: quieter, and owned by the OS

**Priority**: Low
**Status**: ✅ Built 2026-12-03 on `fix/quiet-logs` (for 0.9.1). Log destinations ⏳ later.

The dev host showed about 38,000 journal lines a day. Most came from `LOG_LEVEL=debug` and a development console that printed each entry's fields over several lines (each one a journal entry), but a production install at `info` still logged about 6,800 a day, nearly all routine: every ping sweep twice, every API request, every hourly sync touching each device, Central token requests (with the OAuth client id and the workspace id in the token URL), every AOS-CX login and logout, every inventory read.
- **Built**: those moved to `debug` (API requests to `http`, below `info`; nginx in front keeps an access log). `info` is now run summaries, state changes, connects and startup, about 300 lines a day on the dev fleet. The Central token line no longer carries the client id or URL. `debug-logger.js` ranked only error/warn/info/debug, so `LOG_LEVEL=http`, `verbose` or `silly` silenced every service logger; it ranks winston's full list now. The development console prints one line per entry.
- **Built: rotation belongs to the OS.** `LOG_FILES` defaults to `false` everywhere: logs go to stdout, where journald (bare metal, `journalctl -u nethelper-backend`) or Docker keeps and rotates them. `deploy/docker-compose.yml` gives every service the `local` logging driver at 10 MB × 5 (Docker's default `json-file` driver never rotates). The systemd unit's `/var/log/nethelper` is optional (`ReadWritePaths=-…`) and no longer created by the install steps. `LOG_FILES=true` still writes the winston files (10 MB × 5, rotated by winston; no logrotate rule).
- ⏳ **Later: log destinations.** Decided 2026-12-03 that stdout plus the OS is enough for now. Candidates when someone asks: an admin Logs panel on System Status from an in-memory ring buffer (level/area filters, download; works the same on Docker and bare metal), a runtime log level with automatic revert, a redacted support bundle (logs + version + System Status snapshot) for bug reports, and docs for forwarding (journald `ForwardToSyslog`, Docker's `syslog`/`gelf` drivers) rather than a shipper of our own.

## ✅ Completed Items

Recently shipped (details in the sections above): Automated Device Discovery (item 4), Configuration Backup Scheduling (item 5), Direct-managed device support / SSH config pull (5a), Central-managed detection core (5b), Multi-Vendor Phases 0–2 (5c).

---

## 🗂️ Historical backlog note

The old per-tier backlogs (`backend_todo.txt` / `frontend_todo.txt`, dated March 2025) were reviewed during the 2026-07 doc consolidation and found **obsolete** — every concrete item sampled (execution status transitions, `auth/register`, `auth/me` GET/PUT, nested schedule/execution routes) is already implemented, and they still reference the deleted `aruba-central.service.js`. They were archived, then deleted on 2026-10-19 (git history has them). No open items were carried forward from them.

---

**Last Updated**: 2026-12-03 (item 24: quieter backend logs, OS-owned rotation)
**Maintained By**: Development Team
