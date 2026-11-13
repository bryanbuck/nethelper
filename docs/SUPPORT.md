# NetHelper 0.9: what's supported

NetHelper inventories network devices, tracks whether they're up, and backs up their configurations with change history. It works across vendors and across management planes: cloud-managed (Aruba Central, Juniper Mist) and direct (SSH, REST, NETCONF).

This page lists what works, what has been tested on real equipment, what isn't supported yet, and how to report a problem. Install NetHelper from [`INSTALL.md`](INSTALL.md), then follow [`GETTING_STARTED.md`](GETTING_STARTED.md) for the first steps. Every setting is listed in [`CONFIGURATION.md`](CONFIGURATION.md).

## What's supported

| Platform | How NetHelper reaches it | Inventory | Status | Config backup | Connection test |
|---|---|---|---|---|---|
| Aruba Central (cloud) | New Central API (GreenLake API client), per integration | ✅ | ✅ | ⛔ see below | ✅ |
| Juniper Mist (cloud) | Mist API token, per org/region | ✅ | ✅ | ✅ switches/gateways (JSON snapshot, plus the Junos config over NETCONF when the switch has an IP and a credential); ⛔ APs | ✅ |
| AOS-CX switch (direct) | Device REST API | manual/discovery | ping | ✅ | ✅ |
| AOS-S switch (direct) | SSH CLI | manual/discovery | ping | ✅ | ✅ |
| Junos (direct) | NETCONF, falling back to SSH CLI | manual/discovery | ping | ✅ (`set` format) | ✅ |
| Cisco IOS / IOS-XE (direct) | SSH CLI | manual/discovery | ping | ✅ | ✅ |

Notes:

- **New Central only.** Create the API client in HPE GreenLake and pick your cluster (e.g. US-West-4 → `us4.api.central.arubanetworks.com`), or **Custom…** to type the API base URL of an unlisted (private) instance. Classic Central API gateway apps (`apigw-*` hosts) don't work.
- **Central config backup is not supported.** Central's classic configuration endpoints don't work on New Central tenants, so NetHelper reports "not supported" instead of faking it. An AOS-CX switch managed by Central is still backed up directly over its REST API, when it has an IP address and linked credentials.
- **Mist is intent-based.** Its "backup" is the device's configuration object, stored as sorted JSON so diffs are meaningful. It isn't a CLI running-config. Mist configures APs through templates, so there's no per-AP config to back up, and NetHelper says so. Link a device credential to a Mist-managed EX switch and its backup also holds the Junos `set` config, read over NETCONF (never SSH: Mist owns the switch). If NETCONF fails, the backup still succeeds from Mist and says why.
- **A Mist org token with read access is enough.** NetHelper never writes to Mist.
- **AOS-CX needs its REST API on.** On the switch: `https-server rest access-mode read-write` and `https-server vrf mgmt` (or `default`, whichever VRF NetHelper reaches it on), plus a dedicated account. Details and other switch-side facts: `docs/hardware/AOS_CX_NOTES.md`.
- **Junos NETCONF is off by default.** To use it, enable it with `set system services netconf ssh`. If you don't, NetHelper uses the SSH CLI automatically. (Mist enables it on switches it manages.)
- **The Junos account must be able to read the configuration.** A login class without `view-configuration` passes the connection test, but a config read returns `/* ACCESS-DENIED */` for every section. NetHelper treats that as a failed read: a direct switch's backup fails and names the denied sections, and a Mist-managed switch is backed up from Mist alone, with a warning on the backup. A good read-only class is `set system login class nethelper-ro permissions [ view view-configuration ]` (on a Mist-managed switch, add it through Mist's Additional CLI Commands). Even then Junos withholds a few hierarchies (on an EX4000: scripts, event-options, secret, extension-service); the backup keeps the rest and its warning names what's missing.
- **Cisco IOS and IOS-XE use one SSH path** (`show` commands only), so no feature, license or software version is required beyond SSH itself. **The login must reach privilege 15** to read the configuration: use a privilege-15 account, or add the switch's enable secret to the device credential (NetHelper then types `enable` when the login lands at `>`). Firmware, model, serial and MAC are read from `show version`; the Network Map reads CDP and LLDP. No live port state yet, and NETCONF/RESTCONF on IOS-XE are not used. Details: `docs/hardware/IOS_NOTES.md`.
- **Status** comes from ICMP ping first, then from the device's cloud. A cloud-managed device that its cloud reports online but that doesn't answer NetHelper's ping shows **warning** (hover the status for why): it's up, but NetHelper has no route to it or ICMP is filtered. Its ping alert says the same ("is not answering ping"). The reverse also shows **warning**: a device its cloud reports offline whose address still answers ping. A cloud can keep an offline device's old IP after another device took it, so the ping may be answering for someone else. When NetHelper knows that other device (it holds the same address and can be answering), it stops pinging the offline one, which then shows **offline**, and its page names the device that has the address.
- **Cloud devices stay current on their own.** Devices sync from every cloud integration hourly, and their cloud status, IP, firmware and config state refresh every 5 minutes in between, so cloud-offline alerts open and clear without a manual **Sync**. A device Central reports **Out of sync** (not running the config Central intends) for more than 10 minutes gets a "Config out of sync" alert; turn the rule off under Settings → Alerts if you manage those switches outside Central on purpose. Intervals: `CLOUD_SYNC_INTERVAL`, `CLOUD_STATUS_INTERVAL` (see `docs/CONFIGURATION.md`).
- **Mist changes arrive within a minute or two.** NetHelper keeps a WebSocket open to each Mist org (outbound only, no public URL). A device coming back is seen at its next report, about a minute, and one that goes quiet is checked within a few minutes. Port link changes and restarts of Mist devices, and every cloud status change, are listed under the device's **Live** tab. Settings → Cloud Integrations shows whether the stream is connected. Central has no equivalent NetHelper can use without a public webhook endpoint, so Central devices stay on the 5-minute refresh.
- **Live port/PoE state (AOS-CX only).** The device page's **Live** tab shows each port's link, speed, PoE status and draw, throughput, and CPU/memory while it's open. Turn on **Always monitor** to record link and PoE changes as events even when nobody is watching. The switch pushes changes, so nothing needs configuring on it, and it works on Central-managed switches too (read-only, using the device's linked credentials and IP). Other platforms show "not available yet". Use a dedicated switch account for NetHelper: AOS-CX allows 6 REST sessions per user, and each monitored switch keeps one open.

### How much has been tested on real equipment

| Area | Evidence so far |
|---|---|
| AOS-CX REST (backup, Central-management detection, live state) | Run against a Central-managed 6200F on ML.10.16 (2026-10-15), including PoE and link changes. Backups over REST needed a fix found there: the switch refuses HTTP Basic auth. On 2026-10-20, a clean install backed up two 6300Fs (FL.10.16) and the 6200F, polled them, read their LLDP neighbors, and showed a one-line VLAN change in the backup diff |
| Central inventory sync | Inventory read verified against a live New Central tenant (2026-10-16, 14 devices); the first contact found the field mapping wrong (serial, status, last-seen) and it was fixed. Full syncs, the 5-minute status refresh, the "config out of sync" alert and 7 scope backups ran on clean installs (2026-10-20) |
| Cloud neighbors (Network Map) | Run against both live clouds (2026-10-19): Central's site topology placed four APs and a cloud-only AOS-S switch on their uplink ports, and Mist placed its AP on the EX's port; where a switch's own LLDP saw the same link, the two merged |
| Mist | Run against a live org (2026-10-19, an AP33 and an EX4000-12MP), powered off and then on: inventory sync (status flips to online, IP/firmware/last seen/config status filled, the cloud-offline alert auto-resolves), org and site scope backups (byte-stable across runs), a switch config-object backup, and the connection test reporting Mist's view when the switch can't be reached. First contact fixed the field mapping (site names, last seen, config status) and found a presigned S3 URL in WLANs that changed every read (now stripped). NETCONF to the Mist-managed EX also ran (same day): connection test, firmware/system polls, and LLDP neighbors (the AP and the core switch) all worked first time |
| Junos NETCONF / SSH | NETCONF run against an EX4000-12MP on 24.4R2.25 (Mist-managed, 2026-10-19): test, polls and LLDP worked; the config read showed that an account without `view-configuration` gets placeholders instead of an error (now detected, see below), and that the chassis MAC is in `fpc-mac-base` (fixed). With `view-configuration` added, a full backup ran (Junos `set` config + Mist's object, byte-stable on a repeat run), with four hierarchies Junos still withholds named in the backup's warning. On 2026-10-20 a change made in Mist showed up in both copies' diff. The SSH CLI fallback hasn't run on hardware yet |
| AOS-S SSH | Run against a 2930F on WC.16.11 (2026-10-20): connection test, firmware/system polls, LLDP neighbors, backup, and a diff of a removed VLAN. First contact found the CLI draws a VT100 screen (prompt and echo between cursor moves, so every command timed out) and that an operator login's `show running-config` error was stored as a backup; both are fixed. **The account needs manager rights** to read the configuration |
| Docker Compose / bare-metal packaging | Both installed from the install guide (now `INSTALL.md`) on clean Debian 13 VMs (2026-10-20): Compose with the host-network override (discovery with MACs), an in-place upgrade, the Git mirror pushing to a private GitHub repo; bare metal with systemd, nginx and TLS, surviving a reboot. The run found and fixed several runbook bugs (see `CHANGELOG.md`). `deploy/install.sh`, the GHCR images and `nethelper-admin` (2026-10-21) are tested in CI against a stand-in for Docker, and have not yet been run on a real host. The same goes for the upgrade commands (`install.sh --upgrade`, `nethelper-admin upgrade`, 2026-11-11): tested against stand-ins for Docker, systemd and the download, not yet run on a real host |
| Cloud status and events (Mist) | An AP unplugged on 2026-10-20 showed offline about 3 minutes later (ping alert, then Mist's), and both alerts closed by themselves when it came back |
| Network Map VLAN and VXLAN overlays | VLAN membership read from a 6300F over REST and from Central for a 2930F and a 6300F (2026-11-04). The first capture showed AOS-CX leaves `vlan_mode` empty on plain access ports, which hid most access ports (fixed). VXLAN reads and the tunnel analysis ran against two 6300Fs with a static VXLAN tunnel the same day. Not yet done: checking the map's overlays against the switches' own `show` output, and tunnels learned through EVPN |
| AOS-CX boot images and Live tab VLANs | The `/firmware` read was captured from AOS-CX 10.16 switches (2026-11-04): the switch names the running version `current_version`, which also fixed the Firmware Status page. Description, access VLAN, access → trunk, allowed-VLAN and LAG VLAN changes made from Central reached the Live tab within seconds (2026-11-09) |
| Cisco IOS SSH | Run against a Catalyst 3560E on IOS 15.0(1)SE2 with a privilege-15 login (2026-11-11): connection test, config read (two reads byte-identical), version/model/serial/MAC, LLDP neighbors. First contact found that this IOS leaves the local port out of its LLDP detail (the map would have shown no neighbors) and that the config's header and timestamp lines would have made every backup a change; both are fixed. Not yet run: IOS-XE, the enable-secret path, a restricted login, CDP neighbors |
| Port Identity (Ports tab) | MAC and ARP tables read from four AOS-CX switches (6300F, 6200F) and wired-client lists from two Central tenants and a Mist org (2026-11-10), then two days of 30-minute collection on the dev host (2026-11-10 to 11-12). The captures showed that Central's "disconnected" clients were mostly still in the switch's table, so the switch decides presence where it can be read. Not yet watched for long: aging of quiet clients, and a device moved by hand. The Junos, AOS-S and PoE readers were run on 2026-11-12 against an EX4000-12MP (24.4R2, NETCONF and the SSH fallback, with a read-only login class) and a 2930F (WC.16.11, an operator login): tables captured, parsed, and one read through the collector. **The Cisco IOS reader is built from Cisco's documented output and has not been run on a switch**; nor have a LAG, a port delivering PoE, or DHCP snooping bindings on Junos and AOS-S (the lab switches had none) |
| Application backup | Archives ran on a bare-metal host with `pg_dump` 15 (2026-11-04). Not yet run in the Docker image (`pg_dump` 17) or restored into a fresh Compose stack |

A mock follows the spec, but real equipment is where response-shape surprises show up. **Reports from real Mist orgs, Junos boxes, Cisco IOS/IOS-XE and AOS-S switches are the most useful thing you can send.**

- **What's plugged into each port (Ports tab, switches).** Every 30 minutes NetHelper reads which devices are connected to each switch port: from the switch's own MAC and ARP tables (AOS-CX over REST, Junos over NETCONF, directly managed AOS-S and Cisco IOS over SSH; one sign-in per switch per read), and from Aruba Central's and Juniper Mist's wired-client lists. A port that powers its device shows the PoE draw, and DHCP snooping bindings fill in IP addresses where a switch has them. An admin turns collection on or off and sets the interval under **Settings → Data collection**. The device page's **Ports** tab lists each port's connected devices with their vendor, IP, hostname and the cloud's classification, and operators can give a port a label, location, owner and notes (every change is kept). **Where is…** on the Devices page finds a MAC, IP or hostname across the fleet. Vendor names come from the IEEE registry (bundled, refreshed each release), so almost every device's maker is named. An AOS-S switch managed by Central is read only through Central (NetHelper never opens SSH to a cloud-managed switch). Only wired clients are stored, including the 802.1X user names the clouds report; every signed-in role can see them. `PORT_CLIENTS_ENABLED=false` turns collection off (`docs/CONFIGURATION.md`).
- **Alerts can reach you outside the app.** An admin adds email recipients or a webhook (Slack, Teams, or any JSON receiver) under Settings → Notifications, with a minimum severity and optionally only some rules. Each channel gets one message when an alert opens and one when it resolves; **Test** sends a sample. A channel can also send the alarms Central and Mist raise themselves (**Also send cloud alarms**, optionally only named ones such as Port Flap); acknowledge and clear those in the cloud. Email needs `SMTP_HOST` on the server (`docs/CONFIGURATION.md`).
- **Device groups** are managed on the Devices page (**Groups**, and **Group** on a table selection). Automation triggers use them to pick devices.
- **Status history** is on each device page's **History** tab (ping and cloud status over the last day, week or month, with config backups and restarts marked). The dashboard shows current status.

### Watched devices (printers, cameras, servers and other non-network devices)

Anything with an IP address can be added as a **watched device** from a Discovery scan, a switch's Ports tab, **Where is…**, or by hand (Devices → Watched). NetHelper only pings it: it never signs in, and no credential, platform or cloud is involved. You get its status, a History tab, an availability summary (24 hours, 7 days, 30 days), and, when its MAC is known and a switch NetHelper reads sees it, the switch port it is plugged into. Alerts are off until you turn on **Alert when offline** for the device.

Not for watched devices: configuration backup, connection tests, the Live and Neighbors tabs, firmware, SNMP or any other reading of the device itself. A device that drops ICMP reads offline.

## Not supported yet

- **Cisco Meraki.** It appears as "coming soon" and can't be configured. A Meraki device marked "direct" reports "no transport".
- **Pushing configuration, restore, or rollback.** Backups are read-only.
- **SSH key authentication to devices.** Only passwords. (The Git mirror *can* use an SSH key.) Privileged-mode escalation exists for Cisco IOS only (the credential's enable secret).
- **Automations are experimental.** Only some builder nodes run: Manual, Schedule, Alert and Config Change triggers; Device Property, Alert Severity and Time Window conditions; Create Backup, Raise/Clear/Acknowledge Alert, HTTP Request and Run Discovery actions; and Notification Channel (Slack, Teams, webhook or email channels from Settings → Notifications) and Email notifications. No step writes to a device. Other nodes are marked "not runnable yet", and a workflow that uses them can be saved but not run or activated. Every run is listed under Automations → Run History.
- **Self-service account recovery.** There's no "forgot password". An admin resets it from the Users page, or on the server with `npm run user:manage`.
- **More than one backend instance per database.** The live monitor, alert settle timers and cloud event streams run in memory.
- **arm64 images.** The published images are amd64; on arm64, `install.sh --build` builds them on the host.

## Accounts and roles

There's no self-signup. The first admin is created on the server (see [`INSTALL.md`](INSTALL.md#first-admin)), and admins add everyone else on the **Users** page. Everyone can change their own password from the account menu (top right). Passwords are at least 12 characters.

| Role | Can |
|---|---|
| Viewer | See inventory, status, discovery results, and backup history (not backup contents) |
| Operator | Everything a viewer can, plus: add and edit devices and their credentials, run discovery, backups, and connection tests, view and diff backup contents |
| Admin | Everything an operator can, plus: manage users, cloud integrations, and the Git mirror; delete devices, backups, and scans |

Deleting a user keeps everything they set up (integrations, credentials, the Git mirror config, automations). Ownership moves to the admin who deleted them.

## Reporting a problem

Open an issue at [github.com/bryanbuck/nethelper/issues](https://github.com/bryanbuck/nethelper/issues). For a security problem, don't open an issue: see [`SECURITY.md`](../SECURITY.md). Include:

1. **What you did and what happened**, including the exact error text or a screenshot.
2. **The version.** It's in the page footer (for example `NetHelper 0.9.0`), and `GET /health` returns it too.
3. **Which platform and management plane**: for example "AOS-S 2930F, direct over SSH" or "Mist switch EX4100".
4. **Backend logs from around that time**:
   - Docker: `docker compose logs --since 30m backend`
   - Bare metal: `journalctl -u nethelper-backend --since "30 min ago"`

   Logs mask values under password, token, secret, and similar keys. Still skim them before sending, and **never send backup contents**: device configs contain secrets.
5. For device problems, the result of **Test connection** on the device's page.

For a problem with a real device's response format, a copy of the raw response with secrets removed is the fastest way to a fix. Issues are public: remove hostnames, addresses and serials you don't want to share.
