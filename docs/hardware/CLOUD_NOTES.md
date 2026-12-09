# Cloud APIs: facts from real tenants

What Aruba Central (New Central) and Juniper Mist actually returned, where it differs from or adds to their documentation. Meraki's are in [`../MERAKI.md`](../MERAKI.md). Anonymised captures are in `backend/tests/fixtures/central-live/` and `mist-live/`.

## Aruba Central (New Central)

### Rate limits (2026-11-18 to 12-01)

- 429 replies carry `x-ratelimit-limit: 1700`, `x-ratelimit-remaining: 0` and an `x-ratelimit-reset` that counts down to the same minute every hour: a quota of **1700 requests per hour**, beside the documented **10 per second**.
- One workspace ("Home Network") read 0 remaining within 6–16 minutes of every reset after 1–3 NetHelper calls, while Central's API Gateway page showed 288 requests in 24 h. Another tenant with the same code and volume (about 40 calls an hour) never got a 429. At one moment one API answered "0 left" and another 200 in the same second. The cause is on HPE's side (support ticket opened 2026-12-01).
- So NetHelper retries a 429 once only when the reset is under 60 s away, and never holds later calls (a hold was tried and removed the same day: it blocked calls that would have worked).
- Jobs that start together fetched 3–4 tokens in the same millisecond, and the token endpoint's own 10/s limit answered 429. `getAccessToken()` now shares one in-flight request per integration.

### Alerts (2026-10-22)

- `GET /network-notifications/v1/alerts` works with `filter=status eq 'Active'` and `status in ('Active','Deferred')`; cursor `next`, `limit` ≤ 100. One transient 502 seen.
- Item fields: `id` (a UUID; the docs' `"22071893000:…"` example is wrong), `key` (UUIDv3, distinct per subject, e.g. per OSPF peer), `name`, `category`, `deviceType`, `severity`, `priority`, `status`, `summary`, `createdAt`, `updatedAt` (`""` while active), `clearedReason`, `siteName`, `deferredUntil`, `notes`, `rootCause`.
- **No serial, site id or MAC.** The device appears only in the `summary` text ("…stopped receiving data from gateway AVGW."), which is why NetHelper links an alarm to a device only on a unique name or serial match in the summary.
- `alerts/classification?type=impacted_devices` returns counts per type only.
- 7 of 15 cleared alerts were cleared by timer (`clearedReason: "Due to clear alert timer configuration"`) and one by "Device went offline": a clear doesn't always mean the problem is gone.
- Webhook and stream payloads (documented, not received) carry `alertId` and `impactedEntities.deviceSerial`. The alert stream (`wss://<host>/network-notifications/v1/alert-events`, protobuf in CloudEvents) is **Advance tier only**; webhooks need a public HTTPS endpoint.

### Other reads

- Client list (v1alpha1): `filter` rejects `ipv4`/`macAddress`, `limit=1000` is accepted, and recently disconnected clients are listed too. Device `search=` is free text.
- Scope configuration with `view-type=EFFECTIVE` answers 400 (2026-10-16), so per-device effective config isn't captured. RADIUS shared secrets come back in plaintext (NetHelper fingerprints them).
- The classic `apigw-*` configuration endpoints don't answer on New Central; tokens come from HPE GreenLake SSO, not the API gateway.

## Juniper Mist

### Event stream (2026-10-19)

- The org WebSocket (`api-ws.<region>.mist.com`, `/sites/:id/stats/devices`) carries **no device status**: a device that disconnects just goes quiet. NetHelper uses the stream only as a trigger for its status refresh.
- On the AP33: unplugged, shown offline in about 3 minutes. Unplugging its uplink on the EX4000 (`mge-0/0/0`) recorded `port.link.down` within about 45 s.

### Alarms (2026-10-22)

- `alarms/search?duration=30d` returned nothing: the org's alarm template had `rules: {}`, so Mist generates nothing until rules are enabled.
- `/const/alarm_defs` (248 types): only the marvis group's examples carry `status`, and marvis needs a VNA licence. The 157 infrastructure types are point events in pairs (`switch_down`/`switch_reconnected`, `*_down`/`*_up`), most of the clear types off by default.

### Other reads

- `/orgs/:id/{devices,wired_clients,clients}/search?ip=` filters by exact IP. MACs are stored as bare hex (Central uses colons).
- No rate-limit headers; 5000 requests per hour per token is documented.
