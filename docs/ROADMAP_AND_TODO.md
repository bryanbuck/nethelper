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
- [ ] **3D map and Trace path in the browser** (item 3a): a host-to-host ride found by name/IP/MAC (same VLAN, routed on Sw-CoreA, the Sw-CoreA → Sw-Mgmt gap), 2D edge counts and the Ports `?vlan=` link, the blocked link's collar in 3D and its link panel, by eye. Done 2026-12-11 with a loop cable Lab-Core 3 ↔ Lab-Edge0 1/1/2: STP blocked Lab-Core 3 (Alternate), the link dashed in 2D with its label, Trace path going around it and naming the block when only it connects (checked on the live graph), BPDU protection on the port opening the alert and its removal resolving it. Also 2026-12-11: the 3D toggle, the VLAN 110 tier and the Lab-Edge0 ↔ Lab-Edge1 tunnel (VNI 110) once Lab-Edge0's underlay was recabled, and a VLAN 110 ride over it (headless and on the live graph).
- [ ] **Config drift on the lab** (item 10; ran on a copy of the dev database with a real Sw-Studio backup, 2026-12-27): change a port description on Sw-Studio and run a backup (the alert opens), undo it (it clears), change it again and accept it (it clears at once and names who did); JNEX-01 with NETCONF off keeps its last result.
- [ ] **Junos SSH CLI fallback** (item 5c): connection test, polls and a backup with NETCONF disabled (Port Identity over the fallback already ran).
- [ ] **Ping monitor under a real outage** (item 22): make a few hundred devices silent at once and check System Status → Ping monitor shows the rules tightening, sweeps stay under the interval, and the silent ones go offline after 3 sweeps.
- [ ] **Port Identity aging** (item 19): over a few days, a quiet client going unconfirmed and back, and a device moved by hand showing as moved (settings, notes, roles and **Where is…** passed 2026-11-30).
- [ ] **SSH opt-in on Lab-Core** (item 21): a watched laptop moved behind the Central-managed AOS-S router gets its new address after a Read now.
- [ ] **Watched devices on a real network** (item 21; unverified since `v0.9.1-beta.3`): a watched device's address following its MAC after a real DHCP change; bulk Watch from a Discovery scan in the UI; a pin from the Overview (**Alert when it leaves its port**) raising "Expected device missing from its port" after the device is moved and resolving when it is back.
- [ ] **MCP server with a real assistant** (item 25; Claude Code connected to the dev stack and answered, 2026-12-10): add a token to Claude Desktop from the dialog's snippets, ask about the lab (offline devices, where a MAC is, blast radius of an uplink, the last config change with a `config` token); check the audit rows and a scoped token.
- [ ] **`/metrics` under Zabbix and Grafana** (item 27; Prometheus 3.17, the example rules and `check_nethelper` run by hand passed 2026-12-26: 682 series built in 0.08 s): a Zabbix HTTP agent item with dependent items and the `nethelper_device_info` discovery rule; a discovery rule on `/metrics/inventory` creating hosts (host prototypes, a template per `{#PLATFORM}`), so [`METRICS.md`](METRICS.md) can name the Zabbix versions it works on; an "Open in Zabbix" link template; `check_nethelper` scheduled by a real Nagios or Icinga.
- [ ] **Hourly history on a real install** (item 27): after a few weeks, the device History tab's Response time lane at 30 and 90 days on a busy device (columns, scale, outages), and System Status's trend dialogs for a cloud integration and a scheduled job against what the cards showed at the time.
- [ ] **Checks on more real equipment** (item 26; web page, certificate, TCP, SSH greeting, DNS and NTP checks, and a deciding check through an outage and its recovery, passed 2026-12-26): a camera or firewall that drops ICMP, with a check deciding its status; the sign-in and RADIUS checks.
- [ ] **Discovery's MAC sources in a bridged Docker install** (item 4–5c; routed VLANs, the server's segment and cloud switches matched by IP passed on the lab 2026-12-26).
- [ ] **Unknown and check-decided status on real devices** (items 26 and 3a, in `0.9.3-beta.2`): a direct device with ping turned off reading Unknown on the Devices page and in System Status's counts; a watched device whose check decides its status showing that status on the Network Map, in 2D and 3D.
- [ ] **Reports on the real fleet** (item 28; the Availability figures matched Central's uptimes, and December closed early on a copy matched the recorded days, 2026-12-26): a device merge keeping its history. One report printed from your own browser (page numbers at the bottom right, not doubled by the browser's own footer). In the first days of January 2027, December among the summary's periods and in its "Month by month" table.
- [ ] **NetHelper losing its own network** (items 2 and 22): disconnect the server for ten minutes; no device goes offline, **NetHelper has no network** opens and resolves, the Availability report shows the time as not measured, and one delayed digest arrives afterwards.
- [ ] **The detail panel in daily use** (item 14, in `0.9.3-beta.4`): left open through a real outage and its recovery, it follows along without a reload; the next Marvis alarm links to its device.
- [ ] **Meraki beyond the first organization**: what [`MERAKI.md`](MERAKI.md) "Still open" lists (MX, stacks, templates, `alerting`, a blocked STP port). Captures from testers arrive privately and are scrubbed against identifiers from the raw capture before any become fixtures.

## 🚀 Releases

**Released**: `0.9.0` (2026-11-10), the first without a pre-release suffix; the 0.9.0 betas ran from 2026-10-20 (the repository went public with beta.6, 2026-10-29). Then `v0.9.1-beta.1` (2026-11-11) to `v0.9.1-beta.5` (2026-12-04), and `0.9.1` (2026-12-09); after 0.9.1-beta.5 the maintainer dropped the click-through and the Docker checks as release gates (few users, pre-1.0: reports from users instead). Then `0.9.2-beta.1` (2026-12-10): spanning-tree state on every switch platform with an STP alert rule (item 3a), and the MCP server as a preview (item 25, phases 0 and 1). Then `0.9.2-beta.2` (2026-12-13): the Network Map's VLAN edge, VLANs inferred from the switch port, a 3D view and host-to-host Trace path around STP-blocked links (item 3a); an alert for a pinned device missing from its port (item 19); config backup over SSH for a cloud-managed AOS-S (item 4–5c). Then `0.9.2` (2026-12-20), with no beta.3 (decided 2026-12-16): the two betas, plus multi-value Devices filters (Vendor, Cloud, Connection, Monitoring), History zoom down to 4 hours, the watched-device follow-ups (item 21) and Discovery's auto-detect leaving out container bridges (item 4–5c). Then `0.9.3-beta.1` (2026-12-21): metrics for monitoring tools, hourly ping history and System Status trends (item 27), and service checks with hourly history, bulk actions, sign-in and RADIUS checks (item 26). Then `0.9.3-beta.2` (2026-12-22): where each Discovery MAC came from (item 4–5c), the Unknown status for devices nothing has observed, stopped-schedule alerts for cron schedules, and fixes to unrunnable cron schedules, device merges and service checks. Then `0.9.3-beta.3` (2026-12-23): Reports with a daily status history (item 28), the dashboard's 30-day status trend, View settings and clearer status on the Network Map (item 3a), and slimmer page headings and toolbars. Then `0.9.3-beta.4` (2026-12-24): the detail panel for events and alerts (item 14), the Internet and other clouds on the Network Map (item 3a), a Problems report (item 28), acknowledging offline devices, and the fixes from a review of the release. Then `0.9.3` (2026-12-27), with no beta.5: the four betas, plus notifications held while their destination can't be reached, NetHelper noticing its own network loss (items 2 and 22), quieter logs, Activity's group and text filters, and what the lab checks of 2026-12-26 found.

**Next: `0.9.4`**: the compliance and drift engine (item 10), after a round of dependency updates (Node 24, ssh2 2, Pinia 4). **Then `0.9.5`**: item 25 phases 2–4 (AI analysis and automation steps, on `feat/ai-analyze`). Swapped 2026-12-27. The lab checks before 0.9.3 passed on 2026-12-26: Discovery's MAC sources, service checks, metrics, reports, the month's end, and a filled 0.9.2 database upgraded and restored.

**Major-feature targets** (decided 2026-11-12; the version is the earliest, not a promise):

| Version | Feature | Item |
|---|---|---|
| Tabled | Config restore and rollback (direct AOS-CX and Junos first): tabled 2026-12-21 while NetHelper stays read-only | 20 |
| 0.9.4 | Compliance and drift engine | 10 |
| 0.9.5 | AI analysis and automation steps | 25 |
| 1.0.0 or later | Scale-out (several backend instances) | 12 |
| 1.0.0 | Automation engine GA | 3b |

**Branches in flight** (after every release, rebase each onto `master` and rerun both tiers' CI; when one merges, its migrations must sort after every migration already on `master`, so re-date any that don't and fix their rows in databases that applied them): `feat/ai-analyze` (item 25 phases 2–4, AI automation steps; for 0.9.5; four migrations dated 2026-12-10 to 12-11, to re-date after `20261227120000_config_drift`).

**Deferred past 0.9.0** (decided 2026-11-09):
- ⏳ Tokens are kept in `localStorage`, so an XSS would expose them (the CSP is the guard). Consider an httpOnly, SameSite refresh-token cookie; logout still revokes only the refresh token.
- ⏳ arm64 images (the release publishes amd64 only; `install.sh --build` builds on arm64, untested).
- ⏳ Major upgrades that fail CI as bumps: Prisma 7 (needs a driver adapter; ships as an ES module), Vuetify 4 (new text sizes, grid and breakpoints: its own branch and a look at every page; Vuetify 3 gets fixes until 2027-07-27), ESLint 10, Express 5, Sass 2 (Vite only accepts Sass 1).
- ⏳ Require Node 24 before Node 22's support ends on 2027-04-30 (the images, CI and the install guide moved to 24 on 2026-12-27; `engines` still allows 22).
- ⏳ E2E covers one flow (sign in, Add Device, test, two backups and their diff, app backup); not cloud integrations, discovery, the map, operator and viewer views, phone layout.
- Accepted: CodeQL's request-forgery and certificate-validation alerts on `cx-switch-api.js` (see Device trust below), tokens in `localStorage` (above), the first-admin password printed once (by design); a moderate `uuid` advisory inside `bull`; dev-only `minimatch` and `deepmerge` alerts.
- Considered and not done: a browser first-run setup (a one-time token from the log). It adds auth surface; revisit if the installer isn't enough.

**Deferred past 0.9.1** (release review, 2026-12-07):
- ⏳ **Device trust**: pin each device's SSH host key and AOS-CX/NETCONF certificate on first contact (like the SFTP destination's host key) and refuse a change until an operator accepts it. Today an operator can point a device at another address and its linked credential goes there (`SECURITY.md` "Device trust").
- ⏳ Upgrade commands: bare metal runs `npm ci` as root in the downloaded tree; no signal traps (an interrupt between the two moves leaves no tree at the path); relative bind mounts in `docker-compose.override.yml` aren't carried over; `nethelper-admin restore` wants the archive before `--dry-run`.

## Backlog

### 1. Real-time updates from the clouds
✅ Mist event stream in `v0.9.0-beta.1` (2026-10-20); hourly sync and the 5-minute status refresh since 2026-10-19. Design: `MULTI_VENDOR_ROADMAP.md` §8e–§8f; API facts: [`hardware/CLOUD_NOTES.md`](hardware/CLOUD_NOTES.md).
- ⏳ **Central and Meraki webhooks.** Neither has a stream NetHelper can open; both deliver by HTTP POST to a public HTTPS endpoint, which an in-house install usually lacks (Central's alert stream is Advance tier only). When built: `POST /api/v1/webhooks/<integration>` with a per-integration secret (verify the signature), map deliveries onto the status-refresh trigger, show the last delivery in Settings.

### 2. Alerts and notifications
✅ Stateful alerts in `v0.9.0-beta.1`; email and webhook channels in `v0.9.0-beta.4`; cloud alarms through the channels in `v0.9.0-beta.5`; the in-app email server in `v0.9.1-beta.3`; digests and direct delivery while Redis is down in `v0.9.1-beta.3` (item 23).
- ✅ Built 2026-12-26 for 0.9.3, after the dev server lost its network for over two hours on 2026-12-24: notifications held while their destination can't be reached, and `system.network-lost` instead of every device offline (`own-network.service.js`). ⏳ Not detected in Docker's bridge network; the History tab's own availability still counts that time at the last status.
- ⏳ Rule scoping (per device, group, site), custom thresholds.
- ⏳ Port-flap detection from `port.link.*` events; transport failure alerts beyond backups.
- ⏳ SMS/PagerDuty, per-user subscriptions, quiet hours.
- Not planned: maintenance windows and snooze (decided 2026-12-23, outside the app's purpose): acknowledging an offline device covers "I know it's down".
- Not planned: dependency suppression and escalation chains (decided 2026-12-20, item 27): NetHelper is not an alerting platform; channels deliver, and repeats, escalation and dependencies belong to the tool fed by `/metrics` or `/metrics/check`.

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
  - ⏳ Cisco Meraki: waits on a volunteer's loop test. `spanningTree.statuses` per port from the org-wide `/switch/ports/statuses/bySwitch` (one read per organization, beside the wired clients), with role changes in the switch event log ([`MERAKI.md`](MERAKI.md)); only forwarding ports captured so far (2026-12-09 and 2026-12-15). Meraki raises its own BPDU/root/loop guard alarms; the alert rule already leaves a port such an alarm names (`data.ports`) to it.
  - ⏳ IOS-XE, PVST/RPVST (one instance per VLAN) and Junos MSTP/VSTP: parsers handle several instances, not seen on hardware.
- ⏳ VLANs over Junos (`get-ethernet-switching-interface-information`, may avoid the ACCESS-DENIED config reads) and a direct AOS-S (`show vlans ports … detail`); both need first contact.
- ⏳ VLAN overlay: an SSID's VLAN missing from its AP's switch port, Central gateway VLANs, config-backup parsing as a fallback, VLAN changes in Activity.
- ⏳ VXLAN: Junos VTEPs over NETCONF, Mist `evpn_topologies` as fabric context, Central NetConductor, EVPN BGP session state, an alert for a tunnel going down or one-sided.
- ⏳ IOS-XE and Junos-CLI neighbor parsers on real output.
- ✅ **View settings and clearer status in 2D** (2026-12-22, for 0.9.3): the View menu (Simple/Standard/Detailed, what to hide, fading online devices), per browser; status stripe, icon and tint on the cards, status colors in the minimap. Checked headless on made-up data.
- ✅ **The Internet and other clouds** in `v0.9.3-beta.4`: WAN uplinks from Central, default routes from AOS-CX REST and Mist, clouds drawn by hand, a View toggle; a default gateway that isn't in the inventory is a box of its own. Default route checked on two lab AOS-CX switches 2026-12-23; the uplinks on the 2026-10-19 Central capture only (all lab gateways offline).
  - ✅ Default route from Cisco IOS over SSH, checked on the 3560E 2026-12-23. ⏳ On real output: a layer-2 switch's `ip default-gateway`, a learned route, several next hops, IOS-XE; other VRFs are not read.
  - ⏳ Default routes from Junos (NETCONF `get-route-information`) and AOS-S: capture real replies first (JNEX-01 and the 2930F were unreachable 2026-12-23).
  - ⏳ Meraki MX uplinks (no MX to check against); Central gateways' own default routes.
- ⏳ Live link-state edges from `device:event`; manual links between devices and other annotations (unmanaged switches); watched devices as leaves of their switch port.
- ✅ **0.9.2: VLAN edge, inferred VLANs, 3D view** (built 2026-12-07 on `feat/map-3d`, merged 2026-12-11 for `0.9.2-beta.2`; `MULTI_VENDOR_ROADMAP.md` §8d): the VLAN overlay reaches past the switches (access ports and Port Identity clients per VLAN, "N ports · N clients" or transit only in 2D, halos in 3D, the device panel's "At the edge" linking to the Ports tab's `?vlan=` filter); APs, watched devices and host neighbors without VLANs take their switch port's, with a management VLAN; a 3D view (`?view=3d`; no Experimental chip in the toolbar since 2026-12-11: VLAN tiers under a VXLAN plane, Trace path over collected links); Trace path leaves out links spanning tree blocks (2026-12-11, `link-stp.js`, `PortReadState.stpReadAt`). Checked on the dev lab 2026-12-07; the production build under the nginx CSP on 2026-12-11 (3D chunk loads, no violations).
  - ⏳ VLAN edge: wireless clients behind an AP per VLAN (MACs learned on the AP port, then SSID→VLAN from Central/Mist); a finding when a port's description disagrees with its LLDP neighbor.
  - ✅ Trace path from host to host (2026-12-11, in `0.9.2-beta.2`): either end may be a Port Identity client or watched device found by name, IP or MAC; across VLANs through the device that routes both, else each VLAN's router with the gap between named. Checked on an export of the dev lab (same VLAN, routed on Sw-CoreA, an unread gap Sw-CoreA → Sw-Mgmt, a VLAN routed nowhere).
  - ✅ Blocked links drawn on the map (2026-12-11, in `0.9.2-beta.2`): 2D dashed and faded with "STP blocked" (or "STP blocks VLAN n" with no VLAN picked), 3D a dashed rod with a collar at the blocked end, on the floor and per VLAN tier; legends add the swatch when the map has one. Checked headless on the dev lab export with made-up blocks; a real loop cable still to see.
  - ⏳ Trace path: in 2D; the hops between two routers (routing tables, item 3a has none yet); a VRRP/VSX pair named as such; STP on a LAG for IOS (Po), AOS-S (Trk) and Junos (ae), whose member mapping isn't read yet; the MST instance-to-VLAN map.
  - ⏳ 3D view: per-tier filters, a VRF tier for L3 VNIs, a saved camera, site planes, label decluttering on big maps, a geographic site view. Helpers ported from the "VXLAN Packet Ride" teaching page only once its license is published (keep the author's notice, credit in `README.md`). Not planned: VR, sound, simulated traffic.

### 3b. Automation engine
✅ v1 in `v0.9.0-beta.1`, still experimental: Manual, Schedule, Alert and Configuration Change triggers; Device Property, Alert Severity and Time Window conditions; Create Backup, alert, HTTP Request, Run Discovery, Notification Channel and Email actions (the last four since 2026-11-11).
- ⏳ Not runnable: device-writing actions (reboot, configure, command, firmware: only on top of restore, item 20), Device Status/Threshold/Webhook triggers, User Approval/Custom Script/Device Count conditions, Generate Report/Run Script, SMS.
- ⏳ A per-automation rate limit for alert-triggered runs; a run-history retention setting in the UI; near-real-time config change detection so the Configuration Change trigger doesn't wait for the backup schedule (AOS-CX notifications, Junos commit notifications, the Mist audit stream, Central webhooks).
- **GA criteria (1.0.0)**: every palette node runs or is removed; device-writing actions only on top of restore, with an approval step; event triggers apply a settle time; guard rails (rate limit, retention setting, a cap on concurrent runs); compliance outcomes usable as a trigger or condition; flows checked end to end on hardware, and docs for each node.

### 4–5c. Discovery, backups, direct devices, multi-vendor
✅ Built 2026-07 and shipped in `v0.9.0-beta.1`: Discovery, scheduled config backups and the Git mirror, direct devices over SSH, the AOS-CX Central-management probe, the vendor abstraction (Mist, Junos NETCONF). Later: Meraki as a preview (`v0.9.1-beta.4`), Cisco IOS over SSH (0.9.1), and config backup over SSH for a cloud-managed switch (`Device.sshConfigBackup`, opt-in per switch, AOS-S under Central; checked on Lab-Core 2026-12-12, in `0.9.2-beta.2`). Architecture: `MULTI_VENDOR_ROADMAP.md`.
- ✅ **Discovery: where each MAC came from** (built 2026-12-21, in `0.9.3-beta.2`, 2026-12-22): each scanned host records which source gave its MAC (`DiscoveredDevice.macSource`: the sweep, the server's ARP table, Port Identity, a cloud match by IP, which now fills in the MAC) and, without one, why (`macMissing`: routed, Port Identity off, several MACs on the address, Docker's bridge network, no ARP entry); the results' MAC column shows both. ⏳ Run it on the lab and in a bridged Docker install (waiting list).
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
🔨 Phase 1 (drift from an approved configuration) built and merged 2026-12-27. **Target 0.9.4** (no longer waits for restore, item 20, which is tabled: "restore the baseline" comes with it, if ever). As built: `MULTI_VENDOR_ROADMAP.md` §8b. Decided 2026-12-27: drift first (`0.9.4-beta.1`), rules second (`0.9.4-beta.2`); baselines are chosen by hand, with a bulk action, never set automatically; operators and admins may accept one.

**Phase 1: what is open**
- ⏳ The lab checks under "Waiting on the maintainer".
- Left out on purpose: baselines for cloud scopes (Mist sites, Central groups), golden templates, a dashboard tile, a report, `/metrics`, an MCP tool, and a list of ignored lines the user can edit (when someone needs it).

**Phase 2: compliance rules** (design after phase 1 is in use)
- Required and forbidden lines in CLI text, in rule sets applied by group, vendor or platform; the result per device is compliant, violating or unknown, with a `config.noncompliant` alert. Matched text that holds a secret is never logged or shown to viewers.
- Later: path and value checks for JSON-only devices (Meraki), golden templates, a report with CSV export, compliance as an automation condition, an `AuditLog` viewer with export.
- Open: a rule language for CLI and JSON that isn't a scripting language; where templates live (database or Git mirror).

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
✅ In `v0.9.0-beta.4`. ✅ The detail panel in `v0.9.3-beta.4` (architecture doc §8n): what an event or alert means, what to check, next steps and related data; also on the Alerts page and the dashboard.
- ⏳ New cloud alarm types: `node scripts/event-guide-gaps.js` (from `backend/`) lists the ones this installation has seen that have no guide of their own; add them to `constants/event-guides.js`.
- For future consideration: the user's own notes per alarm type ("here this is always the basement printer"), shown in the panel (asked for later, 2026-12-23).
- ✅ Device-group and text filters built 2026-12-26 for 0.9.3. The text matches stored words only, not a status or restart event's label (the categories do that).
- ⏳ Sync results and discovery imports as items; folding across page boundaries; per-port noise rules once ports carry a role.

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
- ✅ **0.9.2: alert for a pinned device missing from its port** (2026-12-11, for `0.9.2-beta.2`): `port.expected-client`, from a port note's expected MAC after each read (moved / replaced / missing). Checked on the dev lab 2026-12-11 (missing, moved and replaced on Sw-Studio; unpinning resolves at once), in `0.9.2-beta.2`.
- ⏳ An Activity category for Port Identity changes; an alert when an unknown device appears on a port pinned to another (today that shows only once the pinned one is gone).
- ⏳ Push a note's label to the port description: NetHelper's first device write, design first.

### 20. Config restore and rollback
Not started. **Tabled** (decided 2026-12-21): NetHelper stays read-only for now, so no write path is planned; the design below is kept for when that changes. The first write path, so the largest blast radius: plan and review before code. Direction: `MULTI_VENDOR_ROADMAP.md` §8b. Scope first: direct AOS-CX (REST) and Junos (NETCONF), the two transports with an atomic apply and rollback.
- **Safety model** (each a requirement): preview the diff against a fresh read of the device; a verified pre-restore backup; atomic with a way back (Junos `commit confirmed` then confirm after a reachability check; AOS-CX checkpoint before `PUT /fullconfigs/running-config`, rolled back if the device stops answering); refuse a config that drops the management address, the account or the transport where detectable; admin-only, audited, with an alert on a failed or rolled-back restore.
- **Hard refusals**: cloud-managed devices; platforms without an atomic apply (AOS-S, IOS paste) until a safe mechanism is designed; redacted artifacts (cloud scope bundles), and a backup missing hierarchies unless the omission is shown.
- **Phases**: (1) preview and pre-restore backup, no write; (2) Junos; (3) AOS-CX; (4) an automation node with approval, and compliance's "restore baseline"; (5) later IOS (`configure replace` with `reload in`), AOS-S, cloud writes.
- **Testing**: destructive tests on lab devices of every type: a success, a lost management path that must roll back by itself, an interrupted apply, a refused cloud-managed device.

### 21. Watched devices
✅ In `v0.9.1-beta.3` (ping-only `Device` rows of type `endpoint`, availability, Connected to, the address following the MAC, port moves). Run on the real network 2026-11-29. Ruled out (2026-11-13): SNMP, vendor APIs, agents, metric graphs.
- ✅ In `0.9.2` (2026-12-20): bulk category edit; the Watched list's view in the URL and remembered per user (status, category, search, sort, page size); an Activity filter by watched-device category; pin to its port from the Overview (the port note's expected device, so moving it raises `port.expected-client`: no rule of its own).
- ⏳ More passive enrichment on the device page (the cloud's client profile, 802.1X user, LLDP identity); saved filters and the filter bar on the Watched list (it has its own view model, `models/watched-view.js`, not the Network table's); watched devices as leaves of their switch port on the Network Map; CSV import (wait for a request).
- Long-range availability is item 27's hourly ping history (on master for 0.9.3: 90 days, Availability by month), not a rollup of its own; the History tab's event lanes still stop at `DEVICE_EVENT_RETENTION_DAYS`.

### 22. Ping monitor: sweep metrics, capacity, adaptive rules
✅ In `v0.9.1-beta.3`; ping off per device in `v0.9.1-beta.4`. Run on an isolated stack with 300 of 324 devices silent: every sweep stayed under the 60 s interval.
- ⏳ History is lost on restart (the capacity alert then waits 6 h); the ping variables aren't in Settings (validated at startup since `0.9.3-beta.2`); Bull's spacing of an overrunning sweep is measured but untested against a real queue; sub-second timeouts (`ping -W` fractions depend on the iputils version).

### 23. Scale guards
✅ Three batches in `v0.9.1-beta.3`: the decrypt cache, run timing and the overlap guard, the self-health watch, bounds on outbound work, measured indexes and batched prunes, housekeeping, slow-query stats, shared alert summaries, notification digests, batched status broadcasts. The Redis-down check passed 2026-11-29.
- ⏳ A statement timeout per path (a global one would cut the prunes and the app-backup dump short).
- ⏳ Not exercised at runtime: `job.overrun`, `system.event-loop`, `system.db-connections`, `live.capacity`.
- Looked at and left: the ping sweep's row write per device, the hourly sync rewriting every device, whole-fleet responses (`GET /devices` without `limit`, the topology graph). Port Identity's fleet search is three sequential scans (about 0.5 s at 150k sightings); only `pg_trgm` indexes would help.

### 24. Backend logs
✅ For 0.9.1 (2026-12-03): `info` carries run summaries and state changes only; logs go to stdout and the OS rotates them (`LOG_FILES` off by default).
- ⏳ Log destinations, when someone asks: an admin Logs panel from an in-memory ring buffer, a runtime log level with automatic revert, a redacted support bundle, docs for forwarding (journald `ForwardToSyslog`, Docker `syslog`/`gelf`).

### 25. LLM integration: MCP server and AI automation steps
Phases 0 and 1 on master since 2026-12-10, in `0.9.2-beta.1` as a preview. One read-only tool registry (`services/ai/tools/`) behind two ways in: an **MCP server** for the user's own LLM client (one MCP for a mixed estate, task-shaped tools over NetHelper's normalized data instead of each vendor's design-and-build MCP) and **AI steps in automations** (NetHelper calls a model). Each tool declares a data class (`inventory` < `network` < `identity` < `config`), a minimum role and a device-group scope; tokens and provider settings allow classes, and a tool outside them is not listed. Credentials never leave by construction.
- **Phase 0, foundation** (2026-12-10): the config scrubber `utils/config-scrub.js` (AOS-CX, AOS-S, IOS/IOS-XE, Junos text and the JSON formats; secrets become HMAC fingerprints like `utils/config-redact.js`; an unknown platform is refused), checked against the 190 newest real backup artifacts of the lab (AOS-CX text and JSON, IOS, Junos set, Mist and Meraki JSON; that run found the AOS-CX JSON SNMP community, which the scrubber now removes; no AOS-S backup was on hand; run on Lab-Core's config on 2026-12-12, which found that wrapped AOS-S lines hid password hashes, now joined before scrubbing). `ApiToken` (Settings → MCP Access, every role, capped at its own; `nh_` token shown once, SHA-256 stored; 1-365 days; data classes, config granted only by an admin; optional device-group scope; refused by the REST API; an admin password reset revokes a user's tokens). The first `AuditLog` writer (`services/audit.service.js`). The tool registry `services/ai/tools/` (filtering by data class and role, device scope resolved per call, every call audited as `ai.tool-call`) with seven tools: `fleet_summary`, `find_devices`, `get_device`, `list_alerts` (inventory), `device_neighbors` (network), `where_is` (identity), `config_diff` (config, operator+, scrubbed).
- **Phase 1, MCP server** (2026-12-10): `POST /mcp` (`services/ai/mcp-server.js`, `@modelcontextprotocol/sdk` 1.32, stateless Streamable HTTP with JSON responses) behind `authenticateApiToken`, a per-token limit (`MCP_RATE_LIMIT_MAX`, 120/min) and the failed-sign-in limit; `MCP_ENABLED`. Five more tools: `device_history`, `activity` (inventory), `port_details`, `blast_radius` (network), `who_has_address` (identity; stored data only, no cloud lookups), and `list_alerts` takes an id. Prompts `triage_alert` and `explain_change`. `/mcp` in both nginx configs and the Vite proxy; the token dialog shows the Claude Code and Claude Desktop setup; setup page [`MCP.md`](MCP.md). Checked end to end on a scratch database with the SDK's own client (every tool, both prompts, scoped and unscoped tokens, the audit rows). Claude Code connected to the dev stack 2026-12-10; ⏳ Claude Desktop and real questions (waiting list). ⏳ OAuth 2.1 (the MCP authorization spec) instead of pasted tokens.
- **Phase 2, AI Analyze step**: Settings → AI (Anthropic API, or one OpenAI-compatible endpoint for a self-hosted model; key field-encrypted), one call with a chosen context bundle and an output schema. The engine gains step outputs (`{{steps.<id>.<field>}}`) and conditions on them. Use cases: alert triage brief, config change explainer, shift report.
- **Phase 3, AI Investigate step**: a bounded agent loop over the same registry (turns, tokens, timeout, cancel).
- **Guardrails**: the model informs, the graph decides (no model-chosen action, recipient or URL; severity clamped by the node); the `config` class is off by default and always scrubbed; budgets per run/day/month, runs per hour, a cooldown per (automation, device), a kill switch, a usage ledger on System Status and `ai.*` alerts; every MCP tool call and model call audited. Device text (hostnames, port descriptions, LLDP, cloud alarm text) is untrusted input to the model.
- ⏳ Later: an approval node, write tools behind it, an in-app Ask panel, pseudonymizing MACs/IPs/users for cloud models.

### 26. Service checks
Built 2026-12-17; merged to master 2026-12-20 for **0.9.3**; in `0.9.3-beta.1` (2026-12-21) with round 2. A third thing NetHelper watches beside network gear and watched devices: a **check** that a destination answers the way it should, run from the NetHelper server on its own interval. A check belongs to a watched device ("the device's address" follows its IP) or stands alone (an external portal, a public resolver); network gear is refused for now (decided 2026-12-20; the model keeps it open). Six types, Node built-ins only, no stored credential: TCP port, web page (status range, keyword, slow threshold, redirects, self-signed), TLS certificate (expiry warning, trust, name), DNS server (a name and record type from a chosen server, optional expected answer), service greeting (SMTP, SSH, FTP, IMAP banners), NTP server (answers, synchronized, offset). Down after N failures in a row; status changes as `CheckEvent`s; alerts `check.failed` and `check.cert-expiring`; Activity category `check` (off by default); MCP tool `list_checks`; a Checks page and a Checks card on each device's Overview. Loopback and link-local targets are refused, like the HTTP Request step. Run against LAN services on an isolated stack 2026-12-17 (DNS, web pages, SSH greeting, a refused port, the gateway's NTP, the refusals), and the UI in a headless browser (desktop and phone, live updates).
- **Decides the device's status** (decided 2026-12-20, built the same day): one check per watched device may be ticked **Use for the device's status**, for a device that drops ICMP. It then alone sets the status (up = online, degraded = warning, down = offline; `Device.checkStatus`); ping stays as context. The watched-offline alert, the History tab (a check lane and a Status lane) and availability follow it; a check not run yet, turned off or removed hands the status back to ping.
- **Round 2** (built 2026-12-21 for 0.9.3): hourly history per check (`CheckHour`) with a latency chart and availability in the check's details; a History-tab lane per check (deciding or not) with its latency strip; a `checks` section on `/metrics`; "Add check" from Discovery hosts, Port Identity clients, Where is… and the end of the Watch dialog, the type guessed from open ports; bulk actions on `/checks` (run, pause, resume, alerts on/off, delete); two types with a secret, a web page that signs in (Basic, bearer token, custom header) and a RADIUS server (Status-Server, shared secret), stored encrypted and kept only while the check goes to the same place.
- ⏳ Checks on network gear (held back for more thought, 2026-12-21).
- ⏳ Run the RADIUS check against a real RADIUS server (FreeRADIUS with `status_server = yes`; a NAS or controller) (waiting list).
- ⏳ Deferred types (raw sockets or a driver): a login flow, DHCP offer, LDAP bind, SQL login; checks run from another site (a remote probe).

### 27. Metrics for monitoring tools (Prometheus, Zabbix, Nagios)
Decided 2026-12-19: NetHelper doesn't compete with Zabbix, Prometheus or MRTG/Cacti on time series (storage at scale, SNMP setup per switch, years of catch-up). It feeds them what they can't easily get; alerting stays theirs. Boundary and design: `MULTI_VENDOR_ROADMAP.md` §8l. **Target 0.9.3** (moved from 0.9.4 on 2026-12-20): merged right after the 0.9.2 tag; phases A–C in `0.9.3-beta.1` (2026-12-21).
- **Phase A, `GET /metrics`** (built 2026-12-19, on master since 2026-12-20 for 0.9.3): Prometheus text behind an API token with the new `metrics` data class (any role, own token). Device status, ping, cloud, backup, alert and wired-client figures per device, alerts by rule, cloud syncs. NetHelper's health (jobs, ping sweeps, queues, app backups, process) for admin roles. Cached per access, sections independent. Token dialog snippets for Prometheus/Zabbix/curl; guide [`METRICS.md`](METRICS.md); `/metrics` in both nginx configs and the Vite proxy. ⏳ Scrape it from a real Prometheus and a real Zabbix (waiting list); ⏳ STP-blocked port counts (needs a cheap read of `PortReadState` summaries).
- **Phase B** (built 2026-12-19, on master since 2026-12-20 for 0.9.3): metrics export is **opt-in**, off until an admin turns it on in the new Settings → Monitoring tab (`MonitoringConfig`; the endpoints answer 404 and no token gets the class until then). `GET /metrics/inventory` (JSON device list for Zabbix low-level discovery). `GET /metrics/check` (Nagios plugin result for the fleet or one device, mirroring NetHelper's alert rules) and `deploy/monitoring/check_nethelper`. Per-device "Open in" links from up to five URL templates (`{{id}}`, `{{name}}`, `{{ip}}`, `{{serial}}`, `{{mac}}`, `{{model}}`, `{{location}}`) in Settings → Monitoring. ⏳ Run the inventory through a real Zabbix discovery rule (host prototypes, overrides by platform) and `check_nethelper` under a real Nagios or Icinga (waiting list); ⏳ shellcheck the plugin (CI runs it; not installed on the dev VM).
- **Phase C, ping history** (built 2026-12-19, on master since 2026-12-20 for 0.9.3): ping results as one row per device per hour (`DevicePingHour`: checks, replies, offline checks, min/max/average response time), written from memory every 10 minutes and at shutdown, kept `PING_HISTORY_RETENTION_DAYS` (90). A Response time lane on the History tab (min-max band, average, loss tint; average response and pings lost in the totals) and an "Availability by month" card on both device Overviews (`GET /devices/:id/availability`, months in the browser's time zone). Network gear and watched devices alike. Second step built 2026-12-21 for 0.9.3: cloud API calls and job runs rolled up the same way (`SystemHour`, `SYSTEM_HISTORY_RETENTION_DAYS`), shown as 24 h–90 day trends from System Status's Cloud integrations and Scheduled work cards. The Response time lane was looked at on a 90-day view of a seeded copy database (2026-12-21) and now folds hours into wider columns past a week. ⏳ Look at it again on a busy device once real history has built up (waiting list).
- **Phase D dropped** (2026-12-20): no Nagios-style dependency suppression (one alert for a failed switch, the devices behind it tagged unreachable) and no escalation (notify again or a wider channel after N minutes unacknowledged). A switch that stops answering ping may still be forwarding, so NetHelper judges each device by its own checks only and never infers its state from an upstream device; routing, repeats, escalation and dependencies are the monitoring tool's job, not NetHelper's. The item ends at phase C (and its second step).
- Not planned: per-interface counter history, SNMP, running agents or check plugins, user-defined items or thresholds, a graph builder.

### 28. Reports
Decided 2026-12-22: useful rollups from data NetHelper already has, because the clouds' own reporting is weak, without becoming a time-series tool. Design as built: `MULTI_VENDOR_ROADMAP.md` §8m. **Target 0.9.3** (moved from 0.9.4 on 2026-12-22), first in `0.9.3-beta.3` (2026-12-23).
- **Phase 1** (built and merged to master 2026-12-22): the daily status history, four reports (summary, availability, inventory and firmware, config protection) with filters and CSV, three dashboard figures, the report time zone.
- **Phase 2** (built 2026-12-22): a print layout (Letter and A4) to print or save as PDF from the browser; saved monthly summaries (the last 13), compared side by side. ⏳ Look at a print from a current Chrome, Edge and Firefox (page numbers need Chrome or Edge 131; waiting list).
- **Earlier days filled in** (built 2026-12-22): at the first start, up to `DEVICE_EVENT_RETENTION_DAYS` (30) of availability from the logged status changes, marked as estimated.
- **Offline throughout** (built 2026-12-22): devices not online at all in the period are listed apart and left out of the availability figures.
- **Problems** (built 2026-12-23): a fifth report, the devices and sites with the most problems, what is still open, how long problems take to acknowledge and resolve, and the clouds' own alarms.
- ⏳ Phase 3, only to consider, after 0.9.3: an emailed PDF; switch port capacity (used and free ports), which needs full port lists: the clouds mostly give NetHelper the ports with something connected, so first check whether Central, Mist and Meraki can list the rest.
