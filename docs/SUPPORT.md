# NetHelper 0.9: what's supported

NetHelper inventories network devices, tracks whether they're up, and backs up their configurations with change history, across vendors and management planes: cloud-managed (Aruba Central, Juniper Mist, and Cisco Meraki as a preview) and direct (SSH, REST, NETCONF).

This page is the one record of what works and what has run on real equipment. Install from [`INSTALL.md`](INSTALL.md), then follow [`GETTING_STARTED.md`](GETTING_STARTED.md) (the device accounts each platform needs). Every setting: [`CONFIGURATION.md`](CONFIGURATION.md).

## What works, per platform

✅ run on real equipment · 🟡 built and tested against recorded or documented replies, not yet on real equipment · — not available

### Switches read directly

Also applies to a cloud-managed AOS-CX or Junos switch with an IP and a linked device credential (read-only; a cloud-managed switch is never SSHed, except the per-switch opt-ins for Port Identity and for config backup below).

| | AOS-CX (REST) | AOS-S (SSH) | Junos (NETCONF) | Junos (SSH fallback) | Cisco IOS (SSH) | Cisco IOS-XE (SSH) |
|---|---|---|---|---|---|---|
| Connection test, firmware/system polls | ✅ | ✅ | ✅ | 🟡 | ✅ | 🟡 |
| Config backup | ✅ CLI + JSON | ✅ | ✅ `set` format | 🟡 | ✅ | 🟡 |
| Network Map neighbors | ✅ LLDP | ✅ LLDP | ✅ LLDP | 🟡 | ✅ LLDP + CDP | 🟡 |
| VLAN overlay | ✅ | — (✅ through Central) | — (🟡 through Mist) | — | ✅ | 🟡 |
| VXLAN overlay | ✅ static tunnels (🟡 EVPN) | — | — | — | — | — |
| Network Map way out (default route) | ✅ | — | — (✅ through Mist) | — | ✅ static route | 🟡 |
| Port Identity (MAC/ARP tables) | ✅ | ✅ | ✅ | ✅ | ✅ | 🟡 |
| PoE per port | ✅ | ✅ | ✅ | ✅ | ✅ | 🟡 |
| DHCP snooping addresses | — | 🟡 | 🟡 | 🟡 | ✅ | 🟡 |
| Live tab (push port/PoE/STP state) | ✅ | — | — | — | — | — |
| Spanning-tree blocked and guard-held ports | ✅ | ✅ | ✅ | ✅ | ✅ | 🟡 |

Spanning tree is also read from Aruba Central (AOS-CX only; Central reports none for AOS-S) and Juniper Mist; a guard-held port raises an alert unless its cloud already raised one for it. Status for every device comes from ping (and its cloud, if any).

### Clouds

| | Aruba Central (New Central) | Juniper Mist | Cisco Meraki (preview) |
|---|---|---|---|
| Inventory sync, status refresh, connection test | ✅ | ✅ | ✅ |
| Per-device config backup | — (AOS-CX over its REST; AOS-S over SSH, direct or with the per-switch opt-in) | ✅ switches and gateways (JSON); — APs | 🟡 settings snapshot (JSON) |
| Cloud scope backups | ✅ global, site collections, sites, device groups | ✅ org and sites | ✅ org and networks (🟡 templates) |
| Network Map neighbors | ✅ | ✅ | ✅ |
| VLAN overlay | ✅ | 🟡 | 🟡 |
| Network Map way out | ✅ gateways' WAN uplinks | ✅ default gateway and public address | — |
| Port Identity (wired clients) | ✅ | ✅ | ✅ |
| Cloud alarms in Activity and notifications | ✅ | 🟡 (none raised in the test org) | 🟡 |
| Event stream (changes within a minute) | — (webhooks only) | ✅ | — (webhooks only) |
| "Who has this address?" | ✅ | ✅ | ✅ |

### Notes

- **Central: New Central only.** A GreenLake API client and your cluster (or **Custom…** for a private instance); Classic `apigw-*` hosts don't work. Central's own configuration endpoints don't work on New Central, so there is no per-device backup from Central: an AOS-CX switch it manages is still backed up over the switch's REST API. A device Central reports **Out of sync** for over 10 minutes raises "Config out of sync".
- **Mist is intent-based.** A device backup is its configuration object as sorted JSON, not a CLI config; APs are configured by templates, so they have no per-device backup (their config is in the site scope backups). A Mist-managed EX with a device credential also gets its Junos `set` config over NETCONF; if that fails, the backup still succeeds from Mist and says why.
- **Meraki is a preview**, checked on one small organization (switches and access points). It has no running-config: backups are settings snapshots with secrets replaced by fingerprints. Open questions: [`MERAKI.md`](MERAKI.md).
- **Junos**: NETCONF is off by default (`set system services netconf ssh`); without it NetHelper uses the SSH CLI. A login class without `view-configuration` gets `/* ACCESS-DENIED */` placeholders, which NetHelper treats as a failed read; even with it Junos withholds a few hierarchies, which the backup's warning names.
- **Cisco IOS and IOS-XE share one SSH path** (`show` commands only). The login must reach privilege 15, or the credential carries the enable secret. NETCONF/RESTCONF on IOS-XE aren't used.
- **AOS-S** needs a manager-level login to read the configuration.
- **Status** is ping first, then the cloud; when they disagree the device shows **warning** ([what each status means](GETTING_STARTED.md#6-status-and-alerts)). Ping can be turned off per device for cloud gear NetHelper can't route to. Cloud devices sync hourly and refresh status every 5 minutes.
- **Port Identity** (each switch's **Ports** tab, every 30 minutes, **Settings → Data collection**): what is plugged into each port, from the switch's own tables (one sign-in per switch per read) and the clouds' wired-client lists, with vendor, IP, hostname and the cloud's classification; operators add port notes, and **Where is…** searches the fleet. A cloud-managed switch that can't be read over REST or NETCONF (an AOS-S under Central, a Junos switch with NETCONF off) is read only through its cloud unless an operator turns on **Also read its own tables over SSH** on its Ports tab (read-only `show` commands; useful when it routes a VLAN, since the clouds don't report its ARP table). Only wired clients are stored, including 802.1X user names; every role can see them.
- **Live tab (AOS-CX)**: link, speed, PoE, VLANs and throughput as they change, pushed by the switch, also on Central-managed switches. **Always monitor** records changes when nobody is watching and holds one REST session per switch (AOS-CX allows 6 per user).
- **Watched devices** (printers, cameras, servers): only pinged, never signed in to. You get status, History, availability and, when a switch NetHelper reads sees its MAC, the port it is plugged into. No backups, tests or firmware.

### Real equipment it has run on

| Platform | Equipment | What ran | Not yet |
|---|---|---|---|
| AOS-CX | 6200F (ML.10.16), 6300F (FL.10.16), Central-managed and direct, 2026-10-15 to 12-10 | Backups, polls and boot images, LLDP, Live tab incl. VLAN changes pushed from Central and STP changes pushed by the switch, Port Identity, VLAN and static VXLAN reads, STP held by Root Guard and BPDU Guard and a backup port | EVPN tunnels; the map's overlays checked against `show` output |
| AOS-S | 2930F (WC.16.11), 2026-10-20 to 12-12 | Test, polls, LLDP, backup and diff, Port Identity over SSH (operator login), PoE, STP (backup port, BPDU protection, Loop Guard); under Central: config backup and diff over SSH with the opt-in (manager login), Port Identity's SSH opt-in, the config scrubber on its config (2026-12-12) | DHCP snooping bindings |
| Junos | EX4000-12MP (24.4R2), Mist-managed, 2026-10-19 to 12-11 | NETCONF test, polls, LLDP, backup (with Mist's object, byte-stable), Port Identity over NETCONF and the SSH fallback, PoE, STP (backup port, BPDU protection, RSTP disabled or deleted: read as nothing held, 2026-12-11) | Test, polls and backup over the SSH fallback; DHCP snooping bindings; a Junos switch without Mist |
| Cisco IOS | Catalyst 3560E (15.0(1)SE2), 2026-11-11 to 12-10 | Test, polls, backup (byte-identical rereads), LLDP and CDP (an IP phone), VLANs, Port Identity, PoE, DHCP snooping, `enable` from privilege 1, STP (backup port, Loop Guard, BPDU Guard err-disable) | IOS-XE; privilege 2–14; a stack |
| Aruba Central | Two New Central tenants, 2026-10-16 onward | Sync, status refresh, config-out-of-sync alert, scope backups, site topology (with a gateway's WAN uplinks), per-switch VLANs, wired clients, alarms, address lookup, STP of a CX switch | — |
| Juniper Mist | One org (AP33, EX4000-12MP), 2026-10-19 onward | Sync, status flips, device and scope backups, neighbors, event stream (an AP unplugged showed offline in about 3 minutes), wired clients, address lookup, STP per port (backup port, BPDU protection) | An alarm actually raised; VLANs from port stats |
| Cisco Meraki | One organization (MS switches, MR APs), 2026-12-01 and 2026-12-09 | Test, sync, status, device and scope backups (incl. a real config change), neighbors, wired clients, address lookup, cloud alarms (one raised and resolved) | MX appliances, stacks, templates, `alerting` status, a blocked STP port |
| Alerts and the UI | The lab fleet in a browser, 2026-11-30 | Email server, an email and a Slack/Teams webhook channel, one message on open and one on resolve for an unplugged device; Port Identity settings, notes as operator and viewer, **Where is…**, PoE and STP chips; the spanning-tree alert opening on three switches at once (Loop Guard, BPDU Guard) and resolving once the loops were gone (2026-12-10) | Clients aging to unconfirmed and moved over days |
| Discovery and service checks | The lab network from the server's own segment, 2026-12-26 | Scans of the local segment and routed VLANs: MACs from the ARP table, Port Identity and Central, each matching the inventory; web page, certificate, TCP, SSH greeting, DNS and NTP checks; a check deciding a watched device's status through an outage and its recovery | A bridged Docker install; sign-in and RADIUS checks |
| Metrics and reports | The dev fleet (47 devices), 2026-12-26 | Prometheus 3.17 scraping `/metrics` with the example rules; `check_nethelper` run by hand; `/metrics/inventory`; the Availability report against Aruba Central's uptimes | Zabbix; Nagios or Icinga; Grafana |
| AI assistant (MCP) | Claude Code against the dev stack, 2026-12-10 | Connected with an API token and answered questions about the lab | Claude Desktop; a scoped token and the `config` class with a real assistant |
| Install | Clean Debian 13 VMs, 2026-10-20; CI on every push since 2026-11-11 | Compose (with host networking) and bare metal from the install guide; `install.sh -y --build` and an app backup in CI | `install.sh` with the published images and `--host-network` on a real host; `nethelper-admin`; the upgrade commands on a real host; an app backup restored into a fresh Compose stack; SFTP to a real server |

Real equipment is where response-shape surprises show up. **Reports from real Mist orgs, Meraki organizations, Junos boxes, Cisco IOS/IOS-XE and AOS-S switches are the most useful thing you can send.**

## Not supported yet

- **Pushing configuration, restore, or rollback.** NetHelper never writes to a device or a cloud.
- **Live port state off AOS-CX.**
- **Event streams for Central and Meraki**: they offer only webhooks, which need a public endpoint.
- **Wireless clients** (only wired clients are collected).
- **SNMP.** Not planned for now: every platform is read over its API or CLI.
- **SSH key authentication to devices.** Only passwords (the Git mirror and SFTP can use keys). Privileged-mode escalation exists for Cisco IOS only.
- **Automations are experimental.** Only some builder nodes run (Manual, Schedule, Alert and Config Change triggers; Device Property, Alert Severity and Time Window conditions; Create Backup, alert, HTTP Request, Run Discovery and notification actions); none writes to a device. A workflow with other nodes can be saved but not run.
- **Self-service account recovery.** An admin resets passwords on the Users page, or on the server with `npm run user:manage`.
- **More than one backend instance per database** (live monitoring, alert timers and cloud streams are in memory).
- **arm64 images.** The published images are amd64; `install.sh --build` builds on an arm64 host, untested.

## Accounts and roles

There's no self-signup. The first admin is created on the server ([`INSTALL.md`](INSTALL.md#first-admin)); admins add everyone else on the **Users** page. Passwords are at least 12 characters.

| Role | Can |
|---|---|
| Viewer | See inventory, status, Port Identity, discovery results, backup history and config drift (not backup contents or which lines differ) |
| Operator | Also add and edit devices and their credentials, run discovery, backups and connection tests, view and diff backup contents, accept a backup as a device's baseline |
| Admin | Also manage users, cloud integrations, the Git mirror, notifications and app backups; delete devices, backups and scans |

Deleting a user keeps everything they set up (integrations, credentials, the Git mirror config, automations); ownership moves to the admin who deleted them.

## Reporting a problem

Open an issue at [github.com/bryanbuck/nethelper/issues](https://github.com/bryanbuck/nethelper/issues). For a security problem, don't open an issue: see [`SECURITY.md`](../SECURITY.md). Include:

1. **What you did and what happened**, including the exact error text or a screenshot.
2. **The version.** It's in the page footer, and `GET /health` returns it too.
3. **Which platform and management plane**: for example "AOS-S 2930F, direct over SSH" or "Mist switch EX4100".
4. **Backend logs from around that time**:
   - Docker: `docker compose logs --since 30m backend`
   - Bare metal: `journalctl -u nethelper-backend --since "30 min ago"`

   If the problem repeats, `LOG_LEVEL=debug` and a restart before reproducing it gives much more detail ([`OPERATIONS.md`](OPERATIONS.md#logs)). Logs mask secret-looking values; still skim them before sending, and **never send backup contents**: device configs contain secrets.
5. For device problems, the result of **Test connection** on the device's page.

For a problem with a real device's response format, a copy of the raw response with secrets removed is the fastest way to a fix. Issues are public: remove hostnames, addresses and serials you don't want to share.
