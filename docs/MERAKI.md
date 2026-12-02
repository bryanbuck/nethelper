# Cisco Meraki integration (preview)

**Status (2026-11-10, updated 2026-12-01): built from Cisco's API documentation; first run against one real organization on 2026-12-01 (read-only).**
Merged to `master` on 2026-12-01 as a preview (labelled so in Settings). Tests use
reply shapes taken from Cisco's OpenAPI spec (v1.76), plus the live shapes
first contact showed. One small organization (a few switches and APs, no MX)
is not proof for appliances, stacks, templates or large organizations.
This page says what it does, how to try it, and what a tester can send back.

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
3. In NetHelper: Settings → Cloud Integrations → Add → **Cisco Meraki (preview)**.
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
but it hasn't seen a real Meraki reply either. `_summary.json` and the plain
`.json` files keep the real identifiers: they are for you, not for sending.

## First live contact (2026-12-01)

One small organization (two MS switches and three MR APs, one of them long
offline), read-only, no rate limit hit. Worked as built: test, sync, status
(`dormant` → offline), cloud scope backups (stable across reads; SSID PSKs fingerprinted), LLDP/CDP TLV
names (question 3), link-layer shape (4), wired-client filter and
`description` (12), firmware upgrade reads (14). 18 sections answered 400 for
features the network lacks; all became `null` (6). Fixed after it:

- The single-device record has **no `productType`** (the spec example has
  one), so every device backup was refused. The product type now comes from
  the model when it is missing (MS, C9xxx-M → switch; MR, CW → wireless;
  MX, Z → appliance; MG, MV, MT).
- The link-layer read names ports `Port 3` where the switch read and LLDP say
  `3`, so each AP link was drawn twice. `Port N` is now `N`.
- Port Identity: a cloud read lists only ports with clients, so a port whose
  LLDP neighbor is a switch but which has no client of its own showed as idle.
  Classified uplink/AP ports now keep their kind. Meraki reports wireless
  clients bridged by an AP as Wired on the AP's switch port; on an AP port
  only the AP itself is kept.
- The probe's anonymiser missed device names inside LLDP text, switch port
  names, numeric ids carrying the org-id prefix, the customer number, group
  policy names, purchase order numbers, IPv6 ULA prefixes and the MX dynamic
  DNS name. `node scripts/probe-cloud.js --reanonymise <dir>` rebuilds a
  capture's `.anon.json` copies offline after such a fix.

Still open from that org: `alerting` (not seen), resolved alerts (none in the
window), redirects (none failed), unassigned inventory (none), stacks,
appliances, templates.

Read-only probes later the same day (2026-12-01):

- **Address lookup** works: a device's IP finds that device, a client's IP that
  client, an unused or partial address nothing (Meraki's `ip` filter matches
  partially; the exact-match filter drops the rest). `lastSeen` is ISO 8601.
- **Paging**: devices, availabilities, inventory and networks read the same
  with `perPage=3` as with the default; the `rel=next` link carries every
  filter.
- **Network clients depend on the page size.** With `perPage` 50 or more the
  list came back as one short page with no next link; with small pages it
  ran longer. Every client the large pages left out was bridged by an access
  point onto its switch port, where the Ports tab keeps only the AP, so the
  tab is the same either way. Not seen on clients of ordinary ports; watch for
  it in a larger organization.
- **Wired clients without `switchport`** in the network list are, per the
  switch's own `/devices/{serial}/clients`, all on the AP ports: devices
  bridged by the APs. Not placing them is right; no per-switch read needed.
- **Remote devices and ping**: a device NetHelper has no route to (a remote
  site's Meraki gear) showed "warning" and raised a ping alert. Ping can now
  be turned off per device (Edit, or the Devices page's bulk **Ping** action),
  so its status is Meraki's alone.

Since then: firmware is the device's "Running software version" detail
("MS 15.21.1"); the `firmware` field is used only when it is a version (a
long-offline AP reported "Not running configured version"). The anonymised
replies the provider parses are `backend/tests/fixtures/meraki-live/`
(reviewed before publishing; no client data), tested in
`tests/unit/meraki-live.test.js`. Every Meraki request is recorded in the
call ledger, so System Status shows the integration's calls and health.

## What first contact has to confirm

Guesses the code makes because the spec does not say (see above for what the
first organization answered):

1. **Status**: `availabilities` has no last-seen time, so an online device is
   stamped "seen now" and an offline one keeps its previous time. Is `alerting`
   really "up"? What does a never-connected spare report?
2. **Firmware strings** (`wireless-25-14`, `switch-15-21-1`): shown as Meraki
   sends them.
3. **LLDP/CDP TLV names** in the switch discovery read (`System name`,
   `Chassis ID`, `Port ID`, `Management address`, `Device ID`, ...): matched
   loosely, but the real names are unknown. This decides whether the map works.
4. **Link-layer topology** shape (`nodes`/`links`/`ends`): the spec example is
   thin. Used only for APs and appliances.
5. **Snapshot stability**: do any sections change between two reads with no
   config change (timestamps, counters, reordered lists)? Those fields must be
   dropped. Lists whose items all have an `id` are sorted; others (firewall
   rules, ACLs) keep Meraki's order.
6. **Which sections answer 400/404** on real networks (recorded as `null`), and
   whether configuration templates answer the network endpoints at all.
7. **Secrets**: does anything secret come back under a key the redaction
   misses? (`utils/config-redact.js` matches password, passphrase, psk, secret,
   community string, private key, API key, token.)
8. **Alerts**: do the `active` / `resolved` / `tsStart` filters behave as
   assumed, what severities exist beyond critical/warning/informational, and
   which types duplicate NetHelper's own offline detection?
9. **Client search by IP**: `ip` is a partial match and `lastSeen` is ISO 8601
   (both confirmed 2026-12-01).
10. **Redirects and regions**: whether `api.meraki.com` redirects to a shard
    (`nNNN.meraki.com`) for this organization; the key is only ever sent to
    hosts on the same domain as the configured API host.
11. **Unassigned inventory**: spare devices sync as offline devices with no
    site. Is that useful or noise?
12. **Wired clients**: whether `recentDeviceConnections[]=Wired` filters the
    client list (the parser drops wireless clients either way), what
    `switchport` looks like on a stack or an uplink, whether `description` is
    the hostname, and whether `status` stays `Online` while a quiet client is
    still plugged in.
13. **Alert names**: the two suggested in Settings → Notifications ("CRC errors
    detected", "Low power mode") are Cisco's examples; which titles real
    organizations raise.
14. **Firmware upgrades** (captured by the probe, not read by the app yet):
    the shape of the org upgrade history (`firmware/upgrades`), the per-device
    list (`firmware/upgrades/byDevice`) and each network's `firmwareUpgrades`
    (current, available and next scheduled version per product type), and
    whether a read-only key may read them. A Firmware Status view of Meraki's
    upgrade state is built from these captures.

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
- Developed on `wip/meraki` (2026-11-10 to 2026-12-01) and merged to `master`
  after the first live organization. `preview: true` stays until more than one
  organization (and an MX) has been seen.
