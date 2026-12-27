# Cloud APIs: facts from real tenants

What Aruba Central (New Central) and Juniper Mist actually returned, where it differs from or adds to their documentation. Meraki's are in [`../MERAKI.md`](../MERAKI.md). Anonymised captures are in `backend/tests/fixtures/central-live/` and `mist-live/`.

## Aruba Central (New Central)

### Inventory and scopes (2026-10-16)

- Inventory items carry `serialNumber` (not `serial`; filters must use it too), `status` `ONLINE`/`OFFLINE`, `lastSeenAt` (ISO, null while online), `uptimeInMillis`, `siteName`. Some AOS-CX models are reported as a bare `6200`, so the platform comes from the firmware version.
- `scope-maps` and `config-assignments` send `scope-id` as a JSON number above 2^53, which `JSON.parse` rounds (`68797217769316352` → `…350`); those reads use a lossless parse (`exactScopeIds`). The `offset` field of a paged scope reply is unreliable.
- One tenant: 7 scopes, Global about 425 KB (28 library types) in about 30 s, byte-stable across runs.

### Wired clients (2026-11-10)

- `GET /network-monitoring/v1alpha1/clients`: each client has `type` Wired|Wireless, `status`, `connectedDeviceSerial` + `port` (the switch's own format: `2` on AOS-S, `1/1/4` on CX), `vlanId`, `lastSeenAt` (`"0"` while connected), and Central's own profiling (`category`, `function`, `modelOs`, `vendor`, `manufacturer`, `hostName`, `userName` = the 802.1X identity).
- It lists only edge clients (34 of 89 MACs in one switch's table). Every client it called connected was in the switch's MAC table on the same port.
- **"Disconnected" is not absence**: 19 of 20 clients it called disconnected were still in the switch's MAC table. Where the switch can be read, its table decides presence.
- A hostname can be NUL-padded. Profiling is a guess: a USB-C dock behind a Cisco phone was also called "Cisco IP Phone".

### Rate limits (2026-11-18 to 12-01)

- 429 replies carry `x-ratelimit-limit: 1700`, `x-ratelimit-remaining: 0` and an `x-ratelimit-reset` that counts down to the same minute every hour: a quota of **1700 requests per hour**, beside the documented **10 per second**.
- One workspace ("Home Network") read 0 remaining within 6–16 minutes of every reset after 1–3 NetHelper calls, while Central's API Gateway page showed 288 requests in 24 h. Another tenant with the same code and volume (about 40 calls an hour) never got a 429. At one moment one API answered "0 left" and another 200 in the same second. The cause is on HPE's side (support ticket opened 2026-12-01).
- So NetHelper retries a 429 once only when the reset is under 60 s away, and never holds later calls (a hold was tried and removed the same day: it blocked calls that would have worked).
- Jobs that start together fetched 3–4 tokens in the same millisecond, and the token endpoint's own 10/s limit answered 429. `getAccessToken()` now shares one in-flight request per integration.

### Alerts (2026-10-22)

- `GET /network-notifications/v1/alerts` works with `filter=status eq 'Active'` and `status in ('Active','Deferred')`; cursor `next`, `limit` ≤ 100. One transient 502 seen.
- An alert that clears gets a **new `id`**; its `key`, `name` and `createdAt` stay (11 of 11 cleared alerts whose cleared copy was seen, 2026-12-01 to 12-21). The same `key` with another `createdAt` is a new occurrence.
- Item fields: `id` (a UUID; the docs' `"22071893000:…"` example is wrong), `key` (UUIDv3, distinct per subject, e.g. per OSPF peer), `name`, `category`, `deviceType`, `severity`, `priority`, `status`, `summary`, `createdAt`, `updatedAt` (`""` while active), `clearedReason`, `siteName`, `deferredUntil`, `notes`, `rootCause`.
- **No serial, site id or MAC.** The device appears only in the `summary` text ("…stopped receiving data from gateway AVGW."), which is why NetHelper links an alarm to a device only on a unique name or serial match in the summary.
- `alerts/classification?type=impacted_devices` returns counts per type only.
- 7 of 15 cleared alerts were cleared by timer (`clearedReason: "Due to clear alert timer configuration"`) and one by "Device went offline": a clear doesn't always mean the problem is gone.
- Webhook and stream payloads (documented, not received) carry `alertId` and `impactedEntities.deviceSerial`. The alert stream (`wss://<host>/network-notifications/v1/alert-events`, protobuf in CloudEvents) is **Advance tier only**; webhooks need a public HTTPS endpoint.

### Spanning tree (2026-12-10)

`/network-monitoring/v1/switches/{serial}/interfaces` (the read behind the map's per-switch VLANs) carries per port `stpPortState`, `stpPortRole`, `stpPortInconsistent`, `stpInstanceId`, `stpInstanceType`. For a 6300F with a loop cable the far end was `"Blocking"`, `"Backup"`, `stpPortInconsistent: null`. For an AOS-S (2930F) all of them are null, even with STP on. Fixture `central-live/stp-interfaces-loop.json`. A guard-held CX port is covered by Central's own "Inconsistent STP Port" alarm (2026-11-30).

### Other reads

- Client list (v1alpha1): `filter` rejects `ipv4`/`macAddress`, `limit=1000` is accepted, and recently disconnected clients are listed too. Device `search=` is free text.
- Scope configuration with `view-type=EFFECTIVE` answers 400 (2026-10-16), so per-device effective config isn't captured. RADIUS shared secrets come back in plaintext (NetHelper fingerprints them).
- Site topology lists a gateway's WAN uplinks as devices of type `Internet` or `LTE` (no MAC, no model), named after the uplink (`wan0_inet`), with `status` `Up`/`Down`, each linked to the gateway without ports (2026-10-19). A site whose gateway is offline has none (2026-12-23).
- The classic `apigw-*` configuration endpoints don't answer on New Central; tokens come from HPE GreenLake SSO, not the API gateway.

## Juniper Mist

### First contact (2026-10-19)

- Inventory names a site only by `site_id`; sync reads `/orgs/:id/sites` once for the names.
- Inventory has no `last_disconnected` or `adopted`; last seen comes from stats `last_seen` (epoch seconds, kept while offline). Inventory's `version` is the firmware fallback.
- `/stats/devices` defaults to `type=ap` (use `type=all`), and leaves out `config_status` unless `fields` names it; `fields=*` returns kilobytes per device.
- Each WLAN's `portal_template_url` is an S3 link presigned with a temporary AWS token, re-signed on every read: a secret, and the reason site scope backups changed every run until signed queries were stripped.
- `/self` for an org token has `name` and `privileges[].role`, no email.

### Event stream (2026-10-19)

- The org WebSocket (`api-ws.<region>.mist.com`, `/sites/:id/stats/devices`) acks each subscription with `channel_subscribed`; an unknown channel gets no reply.
- Messages are **partial** stats about once a minute per connected device (a switch one message with serial, uptime and `if_stat`; an AP two, keyed by MAC with no serial), each valid for `_ttl` (190 s). **No message carries a status**: a device that disconnects just goes quiet. NetHelper uses the stream only as a trigger for its status refresh.
- On the AP33: unplugged, shown offline in about 3 minutes. Unplugging its uplink on the EX4000 (`mge-0/0/0`) recorded `port.link.down` within about 45 s.

### Alarms (2026-10-22)

- `alarms/search?duration=30d` returned nothing: the org's alarm template had `rules: {}`, so Mist generates nothing until rules are enabled.
- `/const/alarm_defs` (248 types): only the marvis group's examples carry `status`, and marvis needs a VNA licence. The 157 infrastructure types are point events in pairs (`switch_down`/`switch_reconnected`, `*_down`/`*_up`), most of the clear types off by default. 252 types on 2026-12-23 (160 infrastructure, 36 marvis, 36 security, 20 certificate expiry): each has a name, group and severity, and no cause or fix. Neither the Central nor the Meraki API offers one either, which is why NetHelper keeps its own guides.
- Live Marvis alarms (2026-12-23, 57 read) differ from the `alarm_defs` examples: no `suggestion` and no `details`. The subject is in `impacted_entities[]` (`entity_type`, `entity_mac`, `entity_name`, `port_id`, `missing_vlan_id`, `connected_switch_mac`, `connected_switch_name`), with `entity_macs`, `missing_vlan_ids` and `site_id` beside it. For an offline AP, `port_ids` is the port of the **switch it hangs off**, not of the AP.

### Spanning tree (2026-12-10)

The org port stats search (`/api/v1/orgs/:org/stats/ports/search`) carries `stp_state` and `stp_role` per switch port; the map's neighbor read filters to ports with an LLDP neighbor, so NetHelper's STP read is one unfiltered search per org. For an EX4000 with a loop cable: `stp_state: "blocking"`, `stp_role: "backup"`. With BPDU protection: `stp_state: "blocking"`, `stp_role: "disabled-bpdu-inconsistent"`, `up: false`. A port STP doesn't run on has both `""`. Ports are keyed by the switch's `mac`. The stats lag a change by about a minute. Fixture `mist-live/stp-ports-search.json`.

### Other reads

- `wired_clients/search`: `device_mac_port[]` carries the switch MAC, `port_id`, `vlan`, `ip` and `start`/`when` (first and last seen on that port). A listing isn't "present now": a 7-day search returned an offline switch's client last seen 6 days earlier, so the search window is about two collection intervals. Infrastructure (a neighbor switch, via LLDP) is listed as a wired client too.
- `/orgs/:id/{devices,wired_clients,clients}/search?ip=` filters by exact IP. MACs are stored as bare hex (Central uses colons).
- Device stats carry `ip_stat.gateway` (the device's own default gateway) and `ext_ip` (the public address Mist sees it from); an offline device keeps its last ones (2026-12-23).
- No rate-limit headers; 5000 requests per hour per token is documented.
