# NetHelper roadmap and backlog

What is planned, what is open on shipped features, and what waits on hands-on checks. How the code works is in [`MULTI_VENDOR_ROADMAP.md`](MULTI_VENDOR_ROADMAP.md); what each version changed is in [`CHANGELOG.md`](../CHANGELOG.md); what ran on real equipment is in [`SUPPORT.md`](SUPPORT.md); facts observed on real gear are in [`hardware/`](hardware/).

Item numbers are stable identifiers, not priorities. Status lines use absolute dates and name the release a feature shipped in. ✅ done · ⏳ open · 🔨 in progress.

## 🧑‍🔧 Waiting on the maintainer

Checks that need real equipment, a real host or a browser. Each names the item that holds its details; when one is done, delete it here and update [`SUPPORT.md`](SUPPORT.md).

- [ ] **Application backup on a real Docker host** (item 16): build the backend image and check `pg_dump --version` (client 17 from PGDG); Run now against the Compose `postgres:15`; restore that archive into a fresh stack with `docker compose run --rm backend node scripts/app-restore.js`. Only bare metal (pg_dump 15) has been tested.
- [ ] **`deploy/install.sh` on a real Docker host**: a bridge install with the published images, a `--host-network` install, and a re-run; check that `docker compose exec -e NAME` passes the variable through. Optionally `nethelper-admin` on bare metal.
- [ ] **Upgrade commands on real hosts** (item 18; needs two published releases that both have the command): `./install.sh --upgrade` on Docker and `nethelper-admin upgrade` on bare metal; check the backup, `<tree>.previous`, and that the Updates card and status-bar marker clear afterwards.
- [ ] **App backup to a real SFTP server** (item 16): NAS or OpenSSH `internal-sftp`; Save and test, Run now, archives byte-identical, pruning after lowering "Archives to keep", a private-key login.
- [ ] **VLAN overlay on hardware** (item 3a): view `/map` with the VLAN overlay and check ports against `show vlan`; check the Mist EX's ports and whether a Mist trunk lists every allowed VLAN; remove a VLAN from a CX trunk and check the link turns dashed with the right port. The overlay flags Lab-Core 4 ↔ Lab-Edge1 1/1/2 (untagged 110 vs 1): intended?
- [ ] **VXLAN overlay in the browser** (item 3a): Overlay → VXLAN on `/map` (tunnel, panel, VNI picker, desktop and phone); remove a `vtep-peer` and check the tunnel turns "one side only". With EVPN gear: capture `tunnel_endpoints` with `origin: evpn` and an L3 VNI.
- [ ] **Junos SSH CLI fallback** (item 5c): connection test, polls and a backup with NETCONF disabled (Port Identity over the fallback already ran).
- [ ] **Ping monitor under a real outage** (item 22): make a few hundred devices silent at once and check System Status → Ping monitor shows the rules tightening, sweeps stay under the interval, and the silent ones go offline after 3 sweeps.
- [ ] **Port Identity aging** (item 19): over a few days, a quiet client going unconfirmed and back, and a device moved by hand showing as moved (settings, notes, roles and **Where is…** passed 2026-11-30).
- [ ] **SSH opt-in on Lab-Core** (item 21): a watched laptop moved behind the Central-managed AOS-S router gets its new address after a Read now.
- [ ] **MCP server with a real assistant** (item 25; Claude Code connected to the dev stack and answered, 2026-12-10): add a token to Claude Desktop from the dialog's snippets, ask about the lab (offline devices, where a MAC is, blast radius of an uplink, the last config change with a `config` token); check the audit rows and a scoped token. Also run the scrubber on an AOS-S config.
- [ ] **AI automation steps with a real model** (item 25 phases 2 and 3, on `feat/ai-analyze`): `cd backend && npm run db:deploy` (the `ai_config` migration), then in Settings → AI save a key and press Test. With Claude: an AI Analyze step for each use case (alert triage brief, config change explainer, shift report) and an AI Investigate step on a real outage; check the answers, the run history (answer, report, "Looked at", tokens) and the audit rows. With a local Ollama model: does it honor `response_format` json_schema, and does it take tools (Investigate)? In the browser: the Settings → AI tab, both node forms (desktop and phone), the Step Output condition, the run history answer block, System Status → AI.
- [ ] **Meraki beyond the first organization**: what [`MERAKI.md`](MERAKI.md) "Still open" lists (MX, stacks, templates, `alerting`, resolved alerts). Captures from testers arrive privately and are scrubbed against identifiers from the raw capture before any become fixtures.

## 🚀 Releases

**Released**: `0.9.0` (2026-11-10), the first without a pre-release suffix; the 0.9.0 betas ran from 2026-10-20 (the repository went public with beta.6, 2026-10-29). Then `v0.9.1-beta.1` (2026-11-11) to `v0.9.1-beta.5` (2026-12-04), and `0.9.1` (2026-12-09); after beta.5 the maintainer dropped the click-through and the Docker checks as release gates (few users, pre-1.0: reports from users instead).

**Next: `0.9.2-beta.1`** (prepared 2026-12-10): spanning-tree state per port on every switch platform, plus an STP alert rule (item 3a), and the MCP server as a preview (item 25, phases 0 and 1). Then `0.9.2`.

**Major-feature targets** (decided 2026-11-12; the version is the earliest, not a promise):

| Version | Feature | Item |
|---|---|---|
| 0.9.2 | Spanning-tree state per port on every switch platform, plus an STP alert rule (chosen 2026-11-30); the MCP server as a preview (added 2026-12-10) | 3a, 25 |
| 0.9.3 or later | Config restore and rollback (direct AOS-CX and Junos first) | 20 |
| 0.9.4 or later | Compliance and drift engine | 10 |
| 1.0.0 or later | Scale-out (several backend instances) | 12 |
| 1.0.0 | Automation engine GA | 3b |

**Branches in flight**: `feat/map-3d` (experimental 3D Network Map: stacked VLAN/VXLAN planes, a path ride, VLAN edge and inference; not merged); `feat/ai-analyze` (item 25 phases 2-4: the AI Analyze and AI Investigate automation steps, then Phase 4; held for a release after 0.9.2-beta.1); `feat/meraki-capture-0.9.2` (wider Meraki probe plan and the second contact's notes; awaiting review).

**Deferred past 0.9.0** (decided 2026-11-09):
- ⏳ Tokens are kept in `localStorage`, so an XSS would expose them (the CSP is the guard). Consider an httpOnly, SameSite refresh-token cookie; logout still revokes only the refresh token.
- ⏳ arm64 images (the release publishes amd64 only; `install.sh --build` builds on arm64, untested).
- ⏳ Major upgrades that fail CI as bumps: Prisma 7, Vuetify 4, ESLint 10, Express 5. Pinia 4 passes CI but has no breaking-change notes and a new npm releaser: check against the running UI first.
- ⏳ E2E covers one flow (sign in, Add Device, test, two backups and their diff, app backup); not cloud integrations, discovery, the map, operator and viewer views, phone layout.
- Accepted: CodeQL's request-forgery and certificate-validation alerts on `cx-switch-api.js` (see Device trust below), tokens in `localStorage` (above), the first-admin password printed once (by design); a moderate `uuid` advisory inside `bull`; dev-only `minimatch` and `deepmerge` alerts.
- Considered and not done: a browser first-run setup (a one-time token from the log). It adds auth surface; revisit if the installer isn't enough.

**Deferred past 0.9.1** (release review, 2026-12-07):
- ⏳ **Device trust**: pin each device's SSH host key and AOS-CX/NETCONF certificate on first contact (like the SFTP destination's host key) and refuse a change until an operator accepts it. Today an operator can point a device at another address and its linked credential goes there (`SECURITY.md` "Device trust").
- ⏳ Device merge leftovers: `PortClient.goneDetail.deviceId`, device ids in automation trigger configs and Network Map layout keys still name a merged-away device.
- ⏳ Upgrade commands: bare metal runs `npm ci` as root in the downloaded tree; no signal traps (an interrupt between the two moves leaves no tree at the path); relative bind mounts in `docker-compose.override.yml` aren't carried over; `nethelper-admin restore` wants the archive before `--dry-run`.
- ⏳ 16 environment variables are read straight from `process.env`, outside the Joi schema in `config/env.js` (the ping monitor, SSH/NETCONF ports and timeouts, discovery, `BACKUP_GIT_TIMEOUT_MS`, per-area log levels, `ARUBA_CENTRAL_*`): a bad value silently becomes the default.

## Backlog

### 1. Real-time updates from the clouds
✅ Mist event stream in `v0.9.0-beta.1` (2026-10-20); hourly sync and the 5-minute status refresh since 2026-10-19. Design: `MULTI_VENDOR_ROADMAP.md` §8e–§8f; API facts: [`hardware/CLOUD_NOTES.md`](hardware/CLOUD_NOTES.md).
- ⏳ **Central and Meraki webhooks.** Neither has a stream NetHelper can open; both deliver by HTTP POST to a public HTTPS endpoint, which an in-house install usually lacks (Central's alert stream is Advance tier only). When built: `POST /api/v1/webhooks/<integration>` with a per-integration secret (verify the signature), map deliveries onto the status-refresh trigger, show the last delivery in Settings.

### 2. Alerts and notifications
✅ Stateful alerts in `v0.9.0-beta.1`; email and webhook channels in `v0.9.0-beta.4`; cloud alarms through the channels in `v0.9.0-beta.5`; the in-app email server in `v0.9.1-beta.3`; digests and direct delivery while Redis is down in `v0.9.1-beta.3` (item 23).
- ⏳ Rule scoping (per device, group, site), custom thresholds, maintenance windows and snooze.
- ⏳ Port-flap detection from `port.link.*` events; transport failure alerts beyond backups.
- ⏳ SMS/PagerDuty, per-user subscriptions, quiet hours.

### 2a. Cloud alarms (read-only mirror)
✅ Feed-first version in `v0.9.0-beta.4` (2026-10-24): `CloudAlarm`, Activity category, notifications. API facts: [`hardware/CLOUD_NOTES.md`](hardware/CLOUD_NOTES.md).
- ⏳ An active-alarm dashboard card, a Cloud alarms row on the History tab, and local silences (team-wide, operator+, one per occurrence, recording who and why). Never acks or clears in the cloud.
- Open questions before that work:
  - Mist: with alarm rules enabled, is there really no `status`? Is a recurrence a new `id`? Does the org WebSocket serve an alarms channel? Is a VNA/Marvis licence in reach?
  - Central: has the API gained a device serial or site id, or an alert detail endpoint? Does `key` survive a recurrence while `id` changes? Is `Deferred` reported?
  - Central timer clears: show `clearedReason` so a timer clear isn't read as recovery?
  - Mist active state without `status`: treat down/up pairs as one interval?
- Re-probe: `node scripts/probe-cloud.js --integration <name> --out <dir> --get '<path>'` with Mist `/api/v1/orgs/<org>/alarms/search?duration=7d&limit=100` or Central `/network-notifications/v1/alerts?limit=100&filter=status in ('Active','Deferred')`. Two `--get`s with the same path write the same file: use separate `--out`s.

### 3. Live state, history and address lookup
✅ AOS-CX live port/PoE state in `v0.9.0-beta.1`, Mode/VLAN columns and pushed descriptions in 0.9.0; History tab and "Who has this address?" in `v0.9.0-beta.3`; config diffs from History in `v0.9.0-beta.8`. Design: `MULTI_VENDOR_ROADMAP.md` §8c.
- ⏳ Live state for Junos (NETCONF), AOS-S and IOS (SSH) through a poll mode; needs hardware to validate. Optional syslog receiver as a push source (one line of switch config; needs an inbound UDP port).
- ⏳ Who changed a config, and when: Mist org audit logs and the Central audit trail name the admin; AOS-CX and Junos log commits locally. Today History brackets a change between two backups.
- ⏳ History lanes for the live session and the cloud connection state; metric history storage (ping latency, uptime SLA, API success trends).
- ⏳ Mist wireless client search is mapped from the spec only (no wireless client in the test org). Probing an address itself (nmap on one host) was left out as too heavy.
- ⏳ A Redis leader lock so several backends don't watch the same devices (item 12).

### 3a. Network Map
✅ In `v0.9.0-beta.1`; cloud neighbors (Mist, Central) since 2026-10-19; VLAN overlay in `v0.9.0-beta.4`; VXLAN overlay in `v0.9.0-beta.8`; Cisco IOS VLANs and AOS-CX STP state in `v0.9.1-beta.4`. Design: `MULTI_VENDOR_ROADMAP.md` §8d.
- ✅ **0.9.2: spanning-tree state on every switch platform** (on master 2026-12-10, in `0.9.2-beta.1`): the shared shape (`ports/stp.js`), keep-last on a failed STP read, readers built from lab captures on 2026-12-10 (a loop cable per switch, then a guard holding a port) for Cisco IOS, AOS-S, Junos (NETCONF and SSH), AOS-CX (REST and pushed on the notification socket for the Live tab), Mist and Central; the alert rule `port.stp-inconsistent` (guard-held ports only), checked opening on three switches at once and resolving after the loops were removed.
  - ⏳ Cisco Meraki: waits on a volunteer's loop test.
  - ⏳ IOS-XE, PVST/RPVST (one instance per VLAN) and Junos MSTP/VSTP: parsers handle several instances, not seen on hardware.
- ⏳ VLANs over Junos (`get-ethernet-switching-interface-information`, may avoid the ACCESS-DENIED config reads) and a direct AOS-S (`show vlans ports … detail`); both need first contact.
- ⏳ VLAN overlay: an SSID's VLAN missing from its AP's switch port, Central gateway VLANs, config-backup parsing as a fallback, VLAN changes in Activity.
- ⏳ VXLAN: Junos VTEPs over NETCONF, Mist `evpn_topologies` as fabric context, Central NetConductor, EVPN BGP session state, an alert for a tunnel going down or one-sided.
- ⏳ IOS-XE and Junos-CLI neighbor parsers on real output.
- ⏳ Live link-state edges from `device:event`; manual links and annotations (ISP handoff, unmanaged switches); watched devices as leaves of their switch port.

### 3b. Automation engine
✅ v1 in `v0.9.0-beta.1`, still experimental: Manual, Schedule, Alert and Configuration Change triggers; Device Property, Alert Severity and Time Window conditions; Create Backup, alert, HTTP Request, Run Discovery, Notification Channel and Email actions (the last four since 2026-11-11).
- User Approval condition (on `feat/ai-analyze`, item 25 phase 4a): the run waits for an operator's or admin's decision in Run History, then takes the approved or the not-approved branch.
- ⏳ Not runnable: device-writing actions (reboot, configure, command, firmware: only on top of restore, item 20), Device Status/Threshold/Webhook triggers, Custom Script/Device Count conditions, Generate Report/Run Script, SMS.
- ⏳ A per-automation rate limit for alert-triggered runs; a run-history retention setting in the UI; near-real-time config change detection so the Configuration Change trigger doesn't wait for the backup schedule (AOS-CX notifications, Junos commit notifications, the Mist audit stream, Central webhooks).
- **GA criteria (1.0.0)**: every palette node runs or is removed; device-writing actions only on top of restore, with an approval step; event triggers apply a settle time; guard rails (rate limit, retention setting, a cap on concurrent runs); compliance outcomes usable as a trigger or condition; flows checked end to end on hardware, and docs for each node.

### 4–5c. Discovery, backups, direct devices, multi-vendor
✅ Built 2026-07 and shipped in `v0.9.0-beta.1`: Discovery, scheduled config backups and the Git mirror, direct devices over SSH, the AOS-CX Central-management probe, the vendor abstraction (Mist, Junos NETCONF). Later: Meraki as a preview (`v0.9.1-beta.4`) and Cisco IOS over SSH (0.9.1). Architecture: `MULTI_VENDOR_ROADMAP.md`.
- ⏳ Cloud configuration writes (Central profiles, Mist templates): deferred, not rejected (decided 2026-11-12); revisit only after restore (item 20) has run on devices without incident, with guard rails of equal strength.
- ⏳ Git mirror: browse or restore from a commit in the UI (`GET /backups/:id/history` already returns the log); `git gc`/shallow-clone tuning for large fleets. Config backups still write a new file every run even when nothing changed.
- ⏳ S3-compatible and NFS export targets.
- ⏳ SSH key authentication to devices; richer `show version` parsing. (Privilege escalation exists for Cisco IOS only.)
- ⏳ Central: per-device effective config (`view-type=EFFECTIVE` answers 400) and device-level scopes.
- ⏳ Remove the deprecated `/settings/aruba-central` routes at 1.0 (kept until then; decided 2026-12-09).

### 6. Multi-tenancy
Not started. Tenant isolation, per-tenant credentials and roles, per-tenant dashboards.

### 7. Mobile app
Not started. The web app has a phone layout since `v0.9.0-beta.6` (the canvas pages are usable, not optimized). A native app (push notifications, offline cache) only if asked.

### 8. Cloud API health
✅ Per-integration view on System Status (call ledger, health verdict, the cloud's quota, last sync) in `v0.9.1-beta.4`, after Central's hourly quota ran out for days ([`hardware/CLOUD_NOTES.md`](hardware/CLOUD_NOTES.md)).
- ⏳ Persisted history (the ledger starts over on restart); spreading the 5-minute jobs so they don't all start on the same second; Mist's quota (no rate-limit headers).

### 9. Device grouping and tagging
Flat device groups shipped in `v0.9.0-beta.4`. ⏳ Tags, hierarchical groups (region > site > building), group-based access control.

### 10. Compliance and drift engine
Not started. **Target 0.9.4 or later**, after restore so a violation can offer "restore the baseline". Read-only.
- Rule model: required/forbidden lines for CLI text (volatile lines ignored), path/value checks for JSON; rule sets apply by group, vendor or platform; never log matched secret text.
- Baselines: a chosen backup or a golden template; drift is the diff; acknowledging a deliberate change moves the baseline.
- Outputs: compliant / violating / unknown per device (never a guess without a backup), a fleet view, a `config.noncompliant` alert, Activity entries, notifications, an automation condition; CSV/JSON reports.
- Evaluation on each changed backup and on a schedule; never contacts devices.
- Audit log: `AuditLog` exists but nothing writes it; widen coverage, add a viewer and export.
- Open: a rule language for both CLI and JSON that isn't a scripting language; where templates live (database or Git mirror); whether Meraki-style snapshots are in scope.

### 11. Themes
✅ Light, Dark and Classic in `v0.9.0-beta.1`, foreground contrast tested at 4.5:1 since 2026-10-25. ⏳ A per-user (server-side) theme only if asked.

### 12. Scale-out
Not started. **Target 1.0.0 or later**; start when a concrete fleet-size need appears. Targets: thousands of switches and APs, tens of thousands of network clients, up to 100–200 signed-in users. Today's limits: [`INSTALL.md`](INSTALL.md#scale). Keep nginx (or a load balancer) in front: TLS, slow clients, and later WebSocket upgrade with sticky sessions.
1. **Multi-instance readiness** (the blocker): the live monitor, alert settle timers, cloud streams, the API rate-limit store, the System Status sampler, run-stats and notification digests are in memory, and Socket.io has no adapter. Needs `@socket.io/redis-adapter`, a Redis rate-limit store, leader election or sharding for the monitor, streams and timers, and sticky sessions.
2. **Ping throughput**: one `ping` process per check; a raw-ICMP/fping-style sweep if fleets pass a few thousand.
3. **API/worker split**: Bull processors run on the API's event loop; add `WORKER_ROLE=api|worker|all`.
4. **Per-device job concurrency** for config backups (one device at a time today); spread live monitoring (200 per process) across workers once item 1 exists.
5. **Socket fan-out**: scope `device:status:update` and `device:event` to subscribed clients if large fleets make them noisy.

### 13. System Status page
✅ In `v0.9.0-beta.3`. ⏳ Persisted history (beyond an hour, across restarts); per-route latency; aggregation across instances (item 12).

### 14. Activity feed
✅ In `v0.9.0-beta.4`. ⏳ Device-group and free-text filters; sync results and discovery imports as items; folding across page boundaries; per-port noise rules once ports carry a role.

### 15. Saved filters and the remembered view
✅ In `v0.9.0-beta.8`. ⏳ Filters shared with the team; a default saved filter per user; saved views on other tables (backups, alerts, activity) and the Watched list.

### 16. Application backup
✅ Local archives in `v0.9.0-beta.8`; SFTP copies and the overdue alert in `v0.9.1-beta.2`. Restore is CLI-only (`docs/OPERATIONS.md`).
- ⏳ A Git remote destination (encryption required). To settle first: encrypted archives don't delta-compress and history is never rewritten, so every push adds a full archive for good (GitHub refuses files over 100 MB). Options: push less often, one deletable branch per month, or a plain-SQL dump under the config mirror's trust model.
- ⏳ Restore straight from the SFTP copy; a streamed download link for multi-GB archives. Restore from the UI is deliberately left out (the app would replace its own database while running).

### 17. Boot images (Image Information card)
✅ AOS-CX in `v0.9.0-beta.8`. ⏳ AOS-S `show flash` (direct only) and Junos `show system snapshot`, both after first contact; refreshing images with config backups; a fleet "next reboot changes version" column.

### 18. Update notice and upgrade commands
✅ Update check and the upgrade commands in `v0.9.1-beta.1`; safeguards from the 0.9.1 release review (2026-12-07); a pre-release install follows the pre-release channel (2026-12-09). No in-app Update button (decided 2026-11-11: replacing the install needs root on the host, and it would fail exactly when there is no UI to report it). Not yet run on a real host (see the waiting list).
- ⏳ Automatic rollback (needs a restore when migrations ran); signed releases; upgrading a git checkout or the copied systemd unit and nginx files (listed, never overwritten).

### 19. Port Identity
✅ Phase 1 (AOS-CX, the clouds, notes, Where is…) in `v0.9.1-beta.2`; Junos/AOS-S/IOS readers, PoE, DHCP snooping and the Settings toggle in `v0.9.1-beta.3`; the SSH opt-in for cloud-managed switches and the Junos NETCONF-off fallback after the 2026-11-29 hands-on run. All readers ran on hardware (`SUPPORT.md`). Design: `MULTI_VENDOR_ROADMAP.md` §8g.
- Known limits: an SSH platform is signed in to once per interval (visible in its AAA logs); Junos and IOS trunk ports have no untagged VLAN in the read, so a MAC learned in several VLANs keeps the lowest; Central's client list stops at 20,000 clients; aging has run on real data for two days only.
- ⏳ The map's collector on/off and interval in Settings → Data collection (today `TOPOLOGY_ENABLED`/`TOPOLOGY_INTERVAL`); labels on the Network Map.
- ⏳ 802.1X/MAC-auth sessions from directly managed switches; whether viewers should see 802.1X user names (today every role does).
- ⏳ Alert rules for an unexpected or missing pinned client; an Activity category.
- ⏳ Push a note's label to the port description: NetHelper's first device write, design first.

### 20. Config restore and rollback
Not started. **Target 0.9.3 or later.** The first write path, so the largest blast radius: plan and review before code. Direction: `MULTI_VENDOR_ROADMAP.md` §8b. Scope first: direct AOS-CX (REST) and Junos (NETCONF), the two transports with an atomic apply and rollback.
- **Safety model** (each a requirement): preview the diff against a fresh read of the device; a verified pre-restore backup; atomic with a way back (Junos `commit confirmed` then confirm after a reachability check; AOS-CX checkpoint before `PUT /fullconfigs/running-config`, rolled back if the device stops answering); refuse a config that drops the management address, the account or the transport where detectable; admin-only, audited, with an alert on a failed or rolled-back restore.
- **Hard refusals**: cloud-managed devices; platforms without an atomic apply (AOS-S, IOS paste) until a safe mechanism is designed; redacted artifacts (cloud scope bundles), and a backup missing hierarchies unless the omission is shown.
- **Phases**: (1) preview and pre-restore backup, no write; (2) Junos; (3) AOS-CX; (4) an automation node with approval, and compliance's "restore baseline"; (5) later IOS (`configure replace` with `reload in`), AOS-S, cloud writes.
- **Testing**: destructive tests on lab devices of every type: a success, a lost management path that must roll back by itself, an interrupted apply, a refused cloud-managed device.

### 21. Watched devices
✅ In `v0.9.1-beta.3` (ping-only `Device` rows of type `endpoint`, availability, Connected to, the address following the MAC, port moves). Run on the real network 2026-11-29. Ruled out (2026-11-13): SNMP, vendor APIs, agents, metric graphs.
- ⏳ A TCP port check as the alive probe for a device that drops ICMP (one port per device; the first step toward service checks, so a deliberate decision).
- ⏳ More passive enrichment on the device page (the cloud's client profile, 802.1X user, LLDP identity); a category filter in Activity; the Watched list on the Network table's view model (saved filters, filter bar, sorting); an alert when a watched device moves port; bulk category edit; CSV import.

### 22. Ping monitor: sweep metrics, capacity, adaptive rules
✅ In `v0.9.1-beta.3`; ping off per device in `v0.9.1-beta.4`. Run on an isolated stack with 300 of 324 devices silent: every sweep stayed under the 60 s interval.
- ⏳ History is lost on restart (the capacity alert then waits 6 h); the ping variables aren't in `config/env.js` or Settings; Bull's spacing of an overrunning sweep is measured but untested against a real queue; sub-second timeouts (`ping -W` fractions depend on the iputils version).

### 23. Scale guards
✅ Three batches in `v0.9.1-beta.3`: the decrypt cache, run timing and the overlap guard, the self-health watch, bounds on outbound work, measured indexes and batched prunes, housekeeping, slow-query stats, shared alert summaries, notification digests, batched status broadcasts. The Redis-down check passed 2026-11-29.
- ⏳ `job.stalled` doesn't cover config backup or automation schedules (a cron's gaps are uneven).
- ⏳ A statement timeout per path (a global one would cut the prunes and the app-backup dump short).
- ⏳ Not exercised at runtime: `job.overrun`, `system.event-loop`, `system.db-connections`, `live.capacity`.
- Looked at and left: the ping sweep's row write per device, the hourly sync rewriting every device, whole-fleet responses (`GET /devices` without `limit`, the topology graph). Port Identity's fleet search is three sequential scans (about 0.5 s at 150k sightings); only `pg_trgm` indexes would help.

### 24. Backend logs
✅ For 0.9.1 (2026-12-03): `info` carries run summaries and state changes only; logs go to stdout and the OS rotates them (`LOG_FILES` off by default).
- ⏳ Log destinations, when someone asks: an admin Logs panel from an in-memory ring buffer, a runtime log level with automatic revert, a redacted support bundle, docs for forwarding (journald `ForwardToSyslog`, Docker `syslog`/`gelf`).

### 25. LLM integration: MCP server and AI automation steps
Phases 0 and 1 on master since 2026-12-10, in `0.9.2-beta.1` as a preview. One read-only tool registry (`services/ai/tools/`) behind two ways in: an **MCP server** for the user's own LLM client (one MCP for a mixed estate, task-shaped tools over NetHelper's normalized data instead of each vendor's design-and-build MCP) and **AI steps in automations** (NetHelper calls a model). Each tool declares a data class (`inventory` < `network` < `identity` < `config`), a minimum role and a device-group scope; tokens and provider settings allow classes, and a tool outside them is not listed. Credentials never leave by construction.
- **Phase 0, foundation** (2026-12-10): the config scrubber `utils/config-scrub.js` (AOS-CX, AOS-S, IOS/IOS-XE, Junos text and the JSON formats; secrets become HMAC fingerprints like `utils/config-redact.js`; an unknown platform is refused), checked against the 190 newest real backup artifacts of the lab (AOS-CX text and JSON, IOS, Junos set, Mist and Meraki JSON; that run found the AOS-CX JSON SNMP community, which the scrubber now removes; no AOS-S backup was on hand). `ApiToken` (Settings → API tokens, every role, capped at its own; `nh_` token shown once, SHA-256 stored; 1-365 days; data classes, config granted only by an admin; optional device-group scope; refused by the REST API; an admin password reset revokes a user's tokens). The first `AuditLog` writer (`services/audit.service.js`). The tool registry `services/ai/tools/` (filtering by data class and role, device scope resolved per call, every call audited as `ai.tool-call`) with seven tools: `fleet_summary`, `find_devices`, `get_device`, `list_alerts` (inventory), `device_neighbors` (network), `where_is` (identity), `config_diff` (config, operator+, scrubbed). ⏳ Run the scrubber on an AOS-S config.
- **Phase 1, MCP server** (2026-12-10): `POST /mcp` (`services/ai/mcp-server.js`, `@modelcontextprotocol/sdk` 1.32, stateless Streamable HTTP with JSON responses) behind `authenticateApiToken`, a per-token limit (`MCP_RATE_LIMIT_MAX`, 120/min) and the failed-sign-in limit; `MCP_ENABLED`. Five more tools: `device_history`, `activity` (inventory), `port_details`, `blast_radius` (network), `who_has_address` (identity; stored data only, no cloud lookups), and `list_alerts` takes an id. Prompts `triage_alert` and `explain_change`. `/mcp` in both nginx configs and the Vite proxy; the token dialog shows the Claude Code and Claude Desktop setup; setup page [`MCP.md`](MCP.md). Checked end to end on a scratch database with the SDK's own client (every tool, both prompts, scoped and unscoped tokens, the audit rows). Claude Code connected to the dev stack 2026-12-10; ⏳ Claude Desktop and real questions (waiting list). ⏳ OAuth 2.1 (the MCP authorization spec) instead of pasted tokens.
- **Phase 2, AI Analyze step** (built on `feat/ai-analyze` 2026-12-10, rebased onto master after `0.9.2-beta.1`; not merged, held for a later release): Settings → AI (`AiConfig`: Anthropic API or one OpenAI-compatible endpoint, key field-encrypted, kill switch, data classes and device scope, output/context/timeout limits, calls per hour, concurrency, daily/monthly token budgets on the `AiUsage` ledger; migration `20261210180000_ai_config`), the `action:ai-analyze` step (context read through the tool registry, fixed answer: summary, severity clamped by the step, optional label, findings, confidence; cooldown per device) and `condition:step-output`; the engine passes step answers to later steps (`{{steps.<name>.<field>}}`). Alerts `ai.budget-exhausted`, `ai.provider-failed`; usage on Settings → AI and System Status. Setup: [`AI_STEPS.md`](AI_STEPS.md). Tested with a stubbed model only. ⏳ Maintainer: a real call with an Anthropic key and with a local Ollama model (does it honor `response_format` json_schema?); try the three use cases (alert triage brief, config change explainer, shift report). ⏳ No queue of its own: calls run inside the automation job under an in-process concurrency limit rather than a Bull `ai` queue (single instance, like the live monitor). ⏳ Token counts only, no cost estimate (prices change).
- **Phase 3, AI Investigate step** (built 2026-12-10 on `feat/ai-analyze`, as a second commit after Phase 2; not merged, held with it): `action:ai-investigate` (`services/ai/investigate.js`), a bounded loop in which the model calls the registry's tools (the provider's classes and scope, the owner's role capped at operator, every call audited) and then answers with a report plus Phase 2's verdict. Limits per step (rounds 1-20, a run token budget, a time limit 1-30 min; the report is asked for at 80% of the budget or the time), at most 6 tool calls a round, Settings → AI's context size caps everything the tools return in a run; the kill switch, budgets and hourly cap are checked again before every model call (`usage.admit()`), and cancelling the run aborts the call in flight. `llm-client.js` `conversation()` for both providers (Claude: `tool_choice` auto, the closing call with `tool_choice` none and the answer schema, prompt caching on; OpenAI-compatible: function tools). Run history keeps the answer, the report and the tool names with result sizes, never arguments or results. Tested with a stubbed model only. ⏳ Maintainer: a real investigation with Claude and with a local model (does Ollama take tools and `tool_choice: none` with `response_format`?).
- **Before Phases 2 and 3 ship** (both on `feat/ai-analyze`, which merges as a whole):
  - ⏳ The maintainer's checks: "AI automation steps with a real model" under Waiting on the maintainer (migration, real Claude and Ollama runs, the use cases, the browser).
  - ⏳ The Claude call shapes nobody has sent yet: tools with `tool_choice: none` plus `output_config.format` (Investigate's closing call), and top-level `cache_control` on the tool rounds. If either is refused, the closing call can drop the tools (the history then needs its tool blocks turned to text) and caching can move to a block breakpoint.
  - ⏳ `CHANGELOG.md` entry in the release that takes them (Added: AI Analyze and AI Investigate steps, Settings → AI, Step Output condition; Upgrading: one migration, `20261210180000_ai_config`).
  - ⏳ `SECURITY.md`: the stored provider key (field-encrypted, in `rotate-encryption-key.js`, masked key follows its endpoint), and that with Anthropic the data a step reads leaves the network under the account's terms (a local endpoint keeps it in); the prompt-injection stance from [`AI_STEPS.md`](AI_STEPS.md).
  - ⏳ CodeQL: expect `js/request-forgery` on `llm-client.js`'s admin-set endpoint URL (a local Ollama on `localhost` or the LAN is the point of the setting; only admins set it, no redirects); dismiss with that reason, as alert #21 was.
  - Done on the branch: `README.md` links [`AI_STEPS.md`](AI_STEPS.md), `docs/CONFIGURATION.md` says Settings → AI takes no environment variable.
- **Guardrails**: the model informs, the graph decides (no model-chosen action, recipient or URL; severity clamped by the node); the `config` class is off by default and always scrubbed; budgets per run/day/month, runs per hour, a cooldown per (automation, device), a kill switch, a usage ledger on System Status and `ai.*` alerts; every MCP tool call and model call audited. Device text (hostnames, port descriptions, LLDP, cloud alarm text) is untrusted input to the model.
- **Phase 4** (on `feat/ai-analyze`, started 2026-12-10; order 4a → 4d):
  - **4a, User Approval step** (built 2026-12-10): `condition:user-approval` (the builder's placeholder, now runnable) pauses the run: Execution status `waiting`, one `AutomationApproval` row per waiting step (migration `20261211090000_automation_approvals`) holding the engine state and the graph as it ran; other branches go on. An operator or admin (the step can ask for an admin) approves or rejects in Run History with an optional note (audited `automation.approval`), or the wait (15 min to 7 days) runs out; the run then goes on from where it stopped down the true (approved) or false branch, with the graph as it ran even if edited meanwhile (refused if the automation was disabled). The question is a template (`{{steps.<name>.summary}}`); an optional Notification Channel gets it with a link, and operators/admins with the app open see it in the status bar. A cancelled run cancels its approvals; housekeeping expires an approval whose expiry job was lost. Tested with an in-memory database only. ⏳ Maintainer: the flow in the browser (pause, the channel notice, approve, reject, expiry, cancel, a restart while waiting).
  - **4b, proposed actions** (built 2026-12-11): an AI step's "May propose" lets the model propose up to 3 of: acknowledge an alert, Read now on a switch's ports, back up a device now. Targets are resolved inside Settings → AI's device scope (else dropped with the reason); `{{steps.<name>.proposals}}` lists them for the approver and Step Output can test `proposalCount`. The **Carry Out Proposals** step runs them; the workflow can't be saved unless every path to it passes the approved output of an enabled User Approval after the AI step, and the step refuses a run without an approval. Each action is checked again (scope, owner still operator+) and audited `ai.action`. Never device or cloud config writes. Tested with stand-ins only. ⏳ Maintainer: a real model's proposals, approve and carry out each action in the browser.
  - **4c, Ask panel** (built 2026-12-11): the app bar's Ask button (when Settings → AI "Who may ask", new column `AiConfig.askMinRole`, migration `20261211120000_ai_ask`, default operators and admins, allows the user) opens a side panel; a question runs the Investigate loop with the asker's own role inside Settings → AI's classes, scope and budgets (8 rounds, 3 min), shows the tools it calls, can be stopped, and follow-ups send the earlier Q&A as text. Answers go to the user's own socket room, with a poll as fallback. Tested with stand-ins only. ⏳ Maintainer: real questions against Claude and Ollama, the panel on a phone, a viewer vs. an operator asking about config.
  - **4d, pseudonymizing** (built 2026-12-11): Settings → AI "Hide addresses and usernames from the model" (`AiConfig.pseudonymize`, default on, migration `20261211150000_ai_pseudonymize`): MACs and IPs anywhere, usernames, client hostnames and port owners by field, become stable tokens for Analyze, Investigate and Ask, and come back real in tool arguments and answers. Names in free text are not recognized. Tested with stand-ins only. ⏳ Maintainer: check a real model keeps the tokens intact in tool arguments and answers (Claude and a small local model).
  - ⏳ Optional: a per-step answer schema instead of the fixed one.
