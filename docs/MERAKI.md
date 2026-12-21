# Cisco Meraki integration (preview)

**Preview** (labelled so in Settings), since `v0.9.1-beta.4`. Built from Cisco's OpenAPI spec (v1.76) and run read-only against one small organization on 2026-12-01 (switches and access points, no MX). That isn't proof for appliances, stacks, templates or large organizations. This page says what it does, how to try it, and what a tester can send back.

The integration **only reads**. NetHelper never changes anything in Meraki.

## What it does

| Feature | Meraki source | Notes |
|---|---|---|
| Connection test | `/organizations`, `/administered/identities/me` | Checks the key can see the organization and that API access is on |
| Device sync | `/organizations/{id}/inventory/devices`, `/devices`, `/devices/availabilities`, `/networks` | Every claimed device. A Meraki *network* is NetHelper's *site*. APs, switches, appliances get their type; cameras, sensors and the rest sync as "other" |
| Status refresh (5 min) | `/devices/availabilities`, `/devices` | `alerting` counts as online, `dormant` as offline. Meraki itself refreshes this list every 5 minutes |
| Config backup, per device | `/devices/{serial}` plus management interface, switch ports and L3 interfaces, AP radio settings, appliance uplinks | A **settings snapshot** (JSON), not a running-config: Meraki has none |
| Config backup, cloud scopes | organization, each network, each configuration template | Where most Meraki configuration lives: SSIDs, RF profiles, switch settings and ACLs, appliance VLANs, firewall and VPN rules. Secrets (PSKs, SNMP strings, passphrases) are replaced by fingerprints |
| Network Map | `/switch/ports/topology/discovery/byDevice`, `/switch/ports/bySwitch`, `/networks/{id}/topology/linkLayer` | LLDP/CDP neighbors, and switch port VLANs for the VLAN overlay |
| Cloud alarms | `/organizations/{id}/assurance/alerts` | Active and recently resolved health alerts. "Unreachable device" is left out (NetHelper records offline itself) |
| "Who has this address?" | `/devices`, `/networks/{id}/clients?ip=` | Clients are listed per network, so at most 20 networks are asked, nearest first |
| What's plugged into each switch port (Ports tab) | `/networks/{id}/clients` for every network with a switch | Wired clients seen within two collection intervals (an hour by default), with IP, VLAN, hostname, user name and Meraki's device-type guess. Meraki only knows the client's most recent switch port. One request (or more, for over 1000 clients) per network every collection |
| Notification filter | | Settings → Notifications suggests two Meraki alert names from Cisco's examples until real ones have been seen |

Not available: live port state, an event stream (Meraki only offers webhooks,
which need a public endpoint), a config-in-sync indicator, device credentials
or SSH (Meraki devices have no local management NetHelper can use).

A list NetHelper reads for sync, status or alarms that can't be read to the end (over 200 pages, or a next-page link to another host) fails the whole read rather than coming back short: a short device list would make NetHelper release the missing devices.

Rate limit: Meraki allows 10 requests a second per organization, shared by
every API client. NetHelper sends at most 5 a second, one at a time, and waits
out a 429's `Retry-After`. A scope backup of a network with all three product
types is about 50 requests, so a large organization's scope backups take a
few minutes.

## Trying it (testers)

You need a Meraki dashboard administrator account with **read-only** access to
the organization, and a NetHelper release that includes the preview (installed
as in `docs/INSTALL.md`).

1. Install or upgrade NetHelper.
2. In the Meraki dashboard: enable API access (Organization → API & Webhooks),
   create an API key (your profile → API access), and note the organization ID
   (Organization → Settings, bottom of the page).
3. In NetHelper: Settings → API Credentials → Cloud Integrations → Add → **Cisco Meraki (preview)**.
   Pick the region, paste the key and the organization ID, Save, then **Test**.
4. Sync devices (Devices page), then try: Config Backups (a device, and Cloud
   scopes → Run), the Network Map (Refresh), Activity, a device page, and a
   switch's **Ports** tab (**Read now**; Port Identity collection must be on
   under Settings → Data collection).

### What to check

- Does the test pass, and does it name the right organization?
- Are all devices there, with the right type, network name, IP, firmware and
  online/offline status? Do offline or spare devices look sensible?
- Do backups succeed? Change one harmless setting in the dashboard (a port
  name), run the backup again: does the diff show exactly that change? Run it
  twice with no change: is it reported as unchanged?
- Does the map draw the links you expect?
- Do Meraki health alerts appear in Activity?
- On a switch's Ports tab: are the connected devices on the right ports, with
  the right IP and VLAN? Does a device you unplug go away after a collection
  or two?

### What to send back

The most useful thing is a capture of the real API replies. This sends GET
requests only and writes files to a folder outside the app:

```sh
docker compose exec backend node scripts/probe-cloud.js --integration "<integration name>" --out /tmp/meraki-probe
docker compose cp backend:/tmp/meraki-probe ./meraki-probe
```

Each reply is saved twice: `<name>.json` (secrets already replaced) and
`<name>.anon.json` (serials, MACs, names, addresses and public IPs replaced
too). Please send the **`.anon.json`** files and `_summary.anon.json` **privately**
(email, not a public GitHub issue), and look through them first. The
anonymiser replaces Meraki network IDs, serials and the organization ID (also
inside paths and file names), client user names and the names people typed,
and was fixed after the first organization, but another one may hold identifiers it misses. `_summary.json` and the plain
`.json` files keep the real identifiers: they are for you, not for sending.

## What a real organization showed (2026-12-01)

Worked as built: test, sync, status (`dormant` → offline), scope backups (byte-stable across reads; SSID PSKs fingerprinted), LLDP/CDP neighbor names, the link-layer read, the wired-client filter, firmware upgrade reads. Eighteen sections answered 400 for features the network lacks and became `null`.

Fixed after it:
- The single-device record has **no `productType`**, so every device backup was refused. The type now comes from the model when missing (MS, C9xxx-M → switch; MR, CW → wireless; MX, Z → appliance; MG, MV, MT).
- The link-layer read names ports `Port 3` where the switch read and LLDP say `3`, so each AP link was drawn twice.
- A cloud read lists only ports with clients, so an uplink with no client of its own showed as idle; classified uplink/AP ports now keep their kind. Meraki reports clients bridged by an AP as wired on the AP's switch port; there only the AP is kept.
- Firmware is the device's "Running software version" detail ("MS 15.21.1"); the `firmware` field is used only when it is a version (a long-offline AP reported "Not running configured version").
- The probe's anonymiser missed several identifiers (device names in LLDP text, switch port names, org-prefixed ids, the customer number, policy names, PO numbers, IPv6 ULA prefixes, the MX dynamic DNS name). `node scripts/probe-cloud.js --reanonymise <dir>` rebuilds a capture's `.anon.json` copies offline.

Also confirmed: the address lookup (`ip` is a partial match, so NetHelper filters for an exact one; `lastSeen` is ISO 8601); paging (`rel=next` carries every filter); wired clients without `switchport` are all bridged by APs, so not placing them is right. With `perPage` 50 or more the network client list came back as one short page; every client it dropped was AP-bridged, so the Ports tab was the same either way. Watch for it in a larger organization.

A device NetHelper has no route to (a remote site's Meraki gear) shows "warning" from failed pings; turn ping off for it so its status is Meraki's alone.

### A week later (2026-12-09)

A second capture, and a week of a NetHelper install collecting from the same organization:

- **Config change detection**: the organization's administrator changed switch port settings and a switch's STP priority during the week. The next backup reported exactly those changes: the switch's snapshot (port mode, name, type, PoE) and the network scope (STP bridge priority). The other devices and scopes came back unchanged. `configurationUpdatedAt` in the device list moved for every device, including those whose settings hadn't changed, so it can't replace a backup's own change check.
- **Resolved alarms**: a PoE overload (critical) was raised and resolved within minutes. The alarm mirror recorded both, linked to the switch, and the resolved filter returns it.
- **Status**: no device reported `alerting` all week. `/organizations/{id}/devices/statuses` has `lastReportedAt` per device (for a dormant AP, its last contact), which `availabilities` lacks. The provider doesn't read it yet.
- **Redirects**: `api.meraki.com` answered `/organizations` itself (200, no redirect to a shard).
- **Spanning tree** (for 0.9.2): each switch's `/devices/{serial}/switch/ports/statuses` and the org-wide `/switch/ports/statuses/bySwitch` give `spanningTree.statuses` per port. Seen so far: `Forwarding`, `Is edge`, `Is peer-to-peer`, and an empty list on a down port. The per-switch read also has `powerUsageInWh`, LLDP/CDP and `clientCount`. The switch event log (`/networks/{id}/events?productType=switch`) records `stp_port_role_change` (`eventData.old_state`/`new_state`; seen: `disabled`, `designated`, `root`), root elections and port link changes. Its event types include BPDU, root and loop guard. A blocked port hasn't been seen yet.

### A 90-minute capture (2026-12-15)

The same organization, read once a minute for 90 minutes (each switch's port statuses, the org-wide port statuses, device availabilities and statuses, active alerts, the switch event log, wired clients). No loop or guard test took place, so every port still reported only forwarding states. Two facts for reading switch ports:

- **Lag**: a port's change reached the switch event log about four minutes before the port status reads showed it. A reader built on the port status reads trails the event log by that much.
- **PoE**: `powerUsageInWh` is the energy a port delivered over the read's timespan (one day by default; about 200 Wh for an AP, an average near 8 W), not its present draw. Whether a port is delivering power comes from `poe.isAllocated` (true on the AP ports), or from the Wh figure divided by the timespan.

Anonymised replies the provider parses are in `backend/tests/fixtures/meraki-live/` (no client data), tested by `tests/unit/meraki-live.test.js`. Every Meraki request is in the call ledger, so System Status shows the integration's calls and health.

## Still open

Each needs another organization (a tester's `probe-cloud.js` capture is enough):

1. **Status**: is `alerting` really "up"? (Not seen in a week.) What does a never-connected spare report? `availabilities` has no last-seen time, so an online device is stamped "seen now" and an offline one keeps its previous time. `devices/statuses` has `lastReportedAt`, which the provider could read instead.
2. **Appliances, stacks, templates**: MX uplinks and VLANs in backups; a stack's `switchport` in client lists; whether configuration templates answer the network endpoints.
3. **Alerts**: severities beyond critical/warning/informational, which types duplicate NetHelper's own offline detection, and which alert names real organizations raise (Settings → Notifications suggests Cisco's two examples).
4. **Secrets**: anything secret under a key `utils/config-redact.js` misses (it matches password, passphrase, psk, secret, community string, private key, API key, token).
5. **Redirects**: whether the other regions' API hosts redirect to a shard (`nNNN.meraki.com`); `api.meraki.com` didn't. The key is only sent to hosts on the configured API host's domain.
6. **Unassigned inventory**: spares sync as offline devices with no site. Useful or noise?
7. **Wired clients**: whether `status` stays `Online` while a quiet client is still plugged in; the short-page behavior above in a larger organization.
8. **Spanning tree**: what a blocked or guard-held port reports in `spanningTree.statuses` and the event log (only forwarding ports seen so far). Each switch platform's STP state is built from a captured blocked port.
9. **Firmware upgrades**: the probe captures the organization's upgrade history and each network's current, available and scheduled versions; the app doesn't read them yet. A Firmware Status view of them would come from such captures.

## Design notes

- Provider: `backend/src/services/cloud-providers/meraki.provider.js`
  (capabilities `inventory`, `status`, `test`, `config-backup`, `scope-backup`,
  `topology`, `address-lookup`, `alarms`, `wired-clients`). Topology parser:
  `services/topology/parsers/meraki.js`; wired clients
  `services/ports/parsers/cloud-clients.js` `parseMerakiWiredClients`.
- Devices are `vendor: cisco`, `platform: meraki`, `managementMode: cloud`. The
  `cisco/meraki` transport row has no direct transports, so nothing ever tries
  SSH or a device credential.
- Formats: `meraki-settings-json` (device), `meraki-scope-json` (scope types
  `org`, `network`, `config-template`).
- `CLOUD_PROVIDERS.cisco_meraki.implemented` (`backend/src/constants/vendors.js`)
  is the one switch that offers Meraki in Settings; `preview: true` adds the
  label and the notice in the dialog. No database migration.
- `preview: true` stays until more than one organization, and an MX, has been
  seen.
