# NetHelper architecture: devices, transports and clouds

How NetHelper reaches network devices across vendors and management planes, as built. This is the authoritative architecture record: when code and this page disagree, fix one of them in the same change. Planned work is in [`ROADMAP_AND_TODO.md`](ROADMAP_AND_TODO.md), what ran on real equipment in [`SUPPORT.md`](SUPPORT.md), response shapes seen on real gear in [`hardware/`](hardware/). Rules other code must follow are in [`CONVENTIONS.md`](CONVENTIONS.md).

(The filename is historical: this page began as the July 2026 plan for adding Juniper and Cisco. The plan's phases shipped; git history keeps it.)

## 1. The model

- **Vendors**: Aruba (HPE), Juniper, Cisco, other (`Device.vendor`, enum).
- **Platforms** (`Device.platform`, a string validated against `constants/vendors.js`): `aos-cx`, `aos-s`, `junos`, `ios-xe` (Cisco IOS and IOS-XE, one profile), `meraki`. A string, not an enum, because OS families churn faster than vendors; null = unclassified.
- **Two management planes**, `Device.managementMode`:
  - `cloud`: the device belongs to a `CloudIntegration` (Aruba Central, Juniper Mist, Cisco Meraki). NetHelper talks to the provider about it.
  - `direct`: NetHelper reaches the device on the network, over device REST (AOS-CX), NETCONF (Junos) or SSH CLI.
- **Two device classes**: network gear, and watched devices (`type: endpoint`, ping only, §8h). `isNetworkGear()` is the test.
- **Fields drive behavior.** `utils/device-platform.js` reads `platform`/`vendor` first; its Aruba model regexes are only a fallback for legacy rows. Central reports some AOS-CX models as a bare `6200`, so sync takes a switch's platform from its firmware (`XX.10.*` = AOS-CX, `XX.15/16.*` = AOS-S) before the model.
- `constants/vendors.js` is the single source of truth (vendors, platforms, cloud providers, Mist regions, the transport matrix), mirrored by `frontend/src/models/vendors.js` (parity-tested).

## 2. Two abstractions, deliberately not merged

**CloudProvider** talks to a management plane about many devices. **DeviceAPI** (plus the SSH service) talks to one device. Cloud-managed devices don't get a DeviceAPI client, except for the read-only local reads in §3.

### Cloud providers (`services/cloud-providers/`)

`BaseCloudProvider` (methods throw `CapabilityError` by default) with `aruba-central.provider.js`, `mist.provider.js` and `meraki.provider.js`. `CloudProviderFactory`: `forIntegration(row)`, `forDevice(device)`, `activeProviders()`; `activeIntegrations()` also returns the active rows it couldn't instantiate as `skipped`, so a sync reports them instead of treating their devices as gone.

Each provider maps its inventory into a **NormalizedCloudDevice** (`serial`, `name`, `model`, `macAddress`, `ipAddress`, `type`, `vendor`, `platform`, `status`, `firmwareVersion`, `site`, `configInSync`, `raw`) and declares what it can do with `supports(capability)`:

| Capability | Method | Central | Mist | Meraki |
|---|---|---|---|---|
| `inventory`, `status`, `test` | `listInventory()`, `listStatuses()`, `testConnection()` | ✓ | ✓ | ✓ |
| `config-backup` | `getDeviceConfiguration(serial)` | — | ✓ switches, gateways | ✓ settings snapshot |
| `scope-backup` | `listConfigScopes()`, `getScopeConfiguration()` | ✓ | ✓ | ✓ |
| `topology` | `listNeighbors()` (bulk, per run) | ✓ | ✓ | ✓ (with switch VLANs) |
| `switch-vlans` | `getSwitchVlans(serial)` | ✓ | — (VLANs come with neighbors) | — (same) |
| `wired-clients` | `listWiredClients()` | ✓ | ✓ | ✓ |
| `address-lookup` | `findByAddress(ip)` | ✓ | ✓ | ✓ |
| `alarms` | `listAlarms({ since })` | ✓ | ✓ | ✓ |
| `events` | `openEventStream()` | — | ✓ | — |

Provider notes:
- **Central** is New Central only. Tokens come from HPE GreenLake (`sso.common.cloud.hpe.com`, or a workspace token URL for a GreenLake-platform client); the base URL is a cluster picker (plus **Custom…** for private instances). Classic `apigw-*` hosts fail the test with that explanation. Its classic configuration endpoints don't work on New Central, so there is no per-device config from Central: a `CapabilityError`.
- **Mist**: an org API token (`Authorization: Token …`), one of the regional clouds (`MIST_REGIONS`; the wrong host answers 401), `testConnection()` checks the token has privileges on the configured org.
- **Meraki** (preview, `CLOUD_PROVIDERS.cisco_meraki.preview`): an API key, GET only (`request()` throws on any other method), 5 requests per second per organization. Details: [`MERAKI.md`](MERAKI.md).
- Every provider HTTP call goes through `sendRateLimited(send, { context })`, which retries one 429 when the wait is short and records every attempt in the per-integration call ledger (`api-stats.js`; System Status → Cloud integrations). A list that feeds sync fails at a page guard rather than coming back short (§8e).

### Direct transports

- `services/device-api/`: `cx-switch-api.js` (AOS-CX REST, cookie sessions pinned to v10.10), `junos-api.js` over `netconf-client.js`, `device-api-factory.js`.
- `services/ssh-device.service.js`: the interactive CLI, `PLATFORM_PROFILES` keyed `aos-s`, `aos-cx`, `junos`, `ios-xe`, `generic`. A profile carries its pager setup, `config`/`version`/neighbor/`clients`/`vlans` commands, an optional `cleanConfig` and an optional `elevate` step (`enable` on IOS).
- All direct sessions go through the device gate (`utils/device-gate.js`, 2 short sessions per device).

## 3. Routing (`utils/transport-router.js`)

`resolveTransport(device, operation)` returns the transports to try, in order: `cloud`, `device-rest` (AOS-CX REST or Junos NETCONF), `ssh`; an empty list means unsupported. Operations: `config`, `test`, `poll`, `live`, `topology`, `clients`. The per-platform rows are `TRANSPORT_MATRIX` in `constants/vendors.js`:

| Platform | config, test, poll | live | topology, clients |
|---|---|---|---|
| `aruba/aos-cx` | device-rest | device-rest | device-rest |
| `aruba/aos-s` | ssh | — | ssh |
| `juniper/junos` | device-rest (NETCONF), then ssh | — | device-rest, then ssh |
| `cisco/ios-xe` | ssh | — | ssh |
| `cisco/meraki` | — | — | — (cloud only) |

Rules on top of the matrix:
- A **direct** device gets its row (transports that need an IP are dropped without one).
- A **cloud-managed** device gets `device-rest` first when its row lists it and the device has an IP and a linked device credential (read-only local reads: AOS-CX under Central, Junos under Mist), then `cloud`. It is **never SSHed**, with one exception: `Device.sshClientReads` (opt-in per switch, set on its Ports tab) adds `ssh` to `clients` only, so Port Identity can read, for example, the ARP table of a Central-managed AOS-S that routes a VLAN (`sshClientReadsApplies()`).
- `live` never uses the cloud plane.
- A watched device gets nothing for every operation.
- Only "NETCONF is off" (`NETCONF_UNAVAILABLE`) falls through to the next direct transport. A failed read is not retried over SSH: an unreachable switch would be waited for twice.

`config-backup.service.js` `pullConfig()` is the reference dispatcher: an ordered fallback over the list. The connection test (`connection-test.service.js`), the pollers, topology and Port Identity route the same way; `localPollAvailability()` and `imagePollAvailability()` say why a device can't be polled (`cloud-only`, `no-transport`, `no-ip`, `no-credential`, `unsupported`).

## 4. Why each platform uses what it uses

- **Junos: NETCONF, hand-rolled, with the SSH CLI as fallback.** NETCONF is an XML RPC over an SSH subsystem, and `ssh2` (already a dependency) exposes `subsys()`, so no library was needed (the npm `netconf` package's last release was 2022). Its framed messages remove the prompt-matching and echo-stripping that make CLI scraping fragile. NETCONF is off by default on Junos, so a device that refuses the subsystem falls back to the CLI, and the connection test reports which transport answered. Config is read from the `committed` database (the default `candidate` would capture uncommitted edits) in `set` format, falling back to `text` before Junos 15.1.
- **Cisco IOS and IOS-XE: SSH only, one profile.** The CLI is the widest reach with nothing to enable on the switch (IOS 12.2 to IOS-XE 17 behave the same for the commands used), and its text is what people restore from. NETCONF/RESTCONF exist only on IOS-XE 16+ and would cover part of a fleet; not used. Facts: [`hardware/IOS_NOTES.md`](hardware/IOS_NOTES.md).
- **AOS-CX: REST**, cookie sessions (HTTP Basic is refused), which also give config in both forms, live notifications and VXLAN state. Facts: [`hardware/AOS_CX_NOTES.md`](hardware/AOS_CX_NOTES.md).
- **AOS-S: SSH**, a VT100 screen cleaned by `cleanTerminal()`; the AOS-S REST API would need per-switch setup. Facts: [`hardware/AOS_S_NOTES.md`](hardware/AOS_S_NOTES.md).
- **No streaming telemetry, no SNMP.** gNMI, Junos JTI and IOS-XE model-driven telemetry each need per-switch setup (the service, certificates, sometimes a dial-out listener); SNMP would be a new transport, credential type and dependency for every vendor. NetHelper works with the access it already has (decided 2026-10-15, SNMP again 2026-11-12 and 2026-11-13).
- **No writes anywhere** yet (§8b "Restore").

## 5. Cloud integrations

- **One `CloudIntegration` table** with a `provider` discriminator (`aruba_central`, `juniper_mist`, `cisco_meraki`) and a `credentials` JSON whose secret keys are field-encrypted one by one (non-secret keys stay displayable). It replaced the Aruba-only `ArubaCentralConfig` (migration `multi_vendor_phase0`, hand-written SQL for the `central` → `cloud` enum and column renames).
- **Several active integrations are normal**, including two tenants of the same provider. Every device is attributed to the integration that owns it (`Device.cloudIntegrationId`, `SetNull` when the integration is deleted). Central token caches are keyed per integration (Redis `cloud:<integrationId>:access_token`), and one token request is shared per integration.
- **Sync** (`device.service.js` `syncDevicesFromCloud(integrationId?)`) loops the active providers; one failing never aborts the others. Upserts are keyed by serial; with no serial match it adopts the one serial-less row with the same MAC; anything weaker is offered for merge. After the reads, `releaseRemovedDevices()` releases rows an integration owns that its successful, non-empty inventory no longer lists (`managementMode: direct`, event `cloud.removed`).
- **Cloud ownership** (`Device.cloudManaged` + `cloudManagedSource`): `switch-rest` (the AOS-CX Central probe, authoritative, never overwritten by sync), `cloud-config` (Mist's `mist_configured`, read on a config backup), `cloud-inventory` (a Mist AP assigned to a site; every device Central lists).
- **Decision (2026-12-09)**: the deprecated `/settings/aruba-central` routes, kept "for one release" in July, stay until 1.0 and are removed then.

## 8. Subsystems

The numbering skips to keep the labels 8b–8h, which code comments cite.

## 8b. Config backups

**Storage.** Flat files under `BACKUP_STORAGE_PATH`, one immutable file per artifact per run, are **authoritative**: content, download, diff and delete read them. The optional Git mirror (`git-backup.service.js`, single-row `GitBackupConfig`) commits each device's artifacts plus `meta.json` per run and pushes once per batch. It is additive and best-effort (a git failure never fails a backup), and **retention never touches Git history**: rewriting it would need a force-push that breaks clones, so the repo is the long-term archive under a bounded working index. A `CapabilityError` produces no row change and no commit.

**Artifacts.** A backup holds one `ConfigBackupArtifact` per kind (`utils/config-format.js`):
- `cli`: text a person can paste back (`cli-text`, `junos-set`), mirrored as `running-config.cfg` / `.set`.
- `structured`: JSON (`aoscx-json`, `mist-config-json`, `meraki-settings-json`), mirrored as `settings.json`.

AOS-CX yields both from one REST session (`/configs/running-config` as `text/plain`, and `/fullconfigs/running-config`; the CLI read is best effort). A Mist-managed EX holds its NETCONF `set` config and Mist's config object; if NETCONF fails the backup still succeeds from Mist, with `ConfigBackup.warning`. Change detection compares each kind with the same kind last time; diffs take `?kind=`. `ConfigBackup.filePath/format/checksum` mirror the primary artifact (CLI when present).

**Intent-based clouds.** Mist and Meraki have no running-config: a device backup is the cloud's configuration object as canonical (sorted-key) JSON, labeled as such. Mist APs have no per-device config at all (site templates configure them): `CapabilityError`, not a near-empty backup.

**Cloud scopes** (`scope-backup.service.js`, `ScopeBackup`, read-only): what clouds configure above the device. Providers list scopes (`org`, `site-collection`, `site`, `device-group`, Meraki `network`/`config-template`) and return each as canonical JSON (`mist-scope-json`, `central-scope-json`, `meraki-scope-json`); a section the cloud refuses (400/404) is recorded as null. New Central's bundle per scope is its config-assignments and the profiles its scope map lists, plus the profile library at Global. Flat files under `_scopes/` are authoritative; the mirror commits to `_scopes/<integration>/<type>-<id>/`. `integrationId` is a plain column, so history outlives the integration. Manual, or with a schedule's `includeScopes`.

**Redaction.** Scope bundles carry secrets (Central RADIUS shared secrets and a vSphere password in clear, Mist WLAN PSKs, presigned S3 URLs). `utils/config-redact.js` replaces each secret leaf with `[REDACTED hmac:<16 hex>]`, keyed with `ENCRYPTION_KEY`, so a rotated secret still shows in a diff but a leaked backup can't be brute-forced; signed URLs lose their query. The cost: a scope backup can't recreate those secrets, and rotating the key changes every fingerprint once. Device backups are not redacted (they are admin/operator-only).

### Restore (not built; direction)

Planned for 0.9.3 or later; safety model and phases are item 20 in `ROADMAP_AND_TODO.md`. It will be a `restore` operation in the matrix, **only** where the apply is atomic with rollback: Junos NETCONF (`load-configuration` + `commit confirmed`) and direct AOS-CX REST (`PUT /fullconfigs/running-config` after a checkpoint). Refused for `managementMode: cloud` or `cloudManaged`. An SSH paste stays a human action (not atomic; a half-applied config can lock NetHelper out). Cloud writes (editing Central profiles or Mist templates) are a separate feature, deferred until guard rails of equal strength exist.

## 8c. Live port and PoE state

Near-real-time switch state, read over the access NetHelper already has.

1. **Event layer** (`live/state-monitor.service.js`): for devices with `Device.liveMonitoring` (Always monitor) and while a Live tab holds them. Each change is a `DeviceEvent` (`port.link.up|down`, `port.admin.*`, `port.poe.up|down|fault`, `monitor.connected|disconnected`) and a `device:event`. One idle socket per device; traffic only on change. Events are raw (a PoE device bounces its link while booting); consumers apply their own settle time.
2. **Live view** (`live/live-view.service.js`): while someone watches, counters every `LIVE_VIEW_POLL_INTERVAL` become rates, PoE draw and CPU/memory in room `device:live:<id>`. Nothing is stored.

Delivery per platform is `PLATFORMS[*].liveState`: AOS-CX `push` (the REST notification WebSocket, one topic per port plus PoE, LAG and VLAN topics); every other platform `null`. The monitor also has a `poll` mode (re-read and diff every `LIVE_STATE_POLL_INTERVAL`) a platform can use once it has a `getPortState()` reader.

Correctness: every (re)connect takes a full snapshot and diffs it against the last (`source: resync`), as does a sequence gap, a periodic `LIVE_RESYNC_INTERVAL` (which also keeps the REST session alive: an open notification socket doesn't), and the ping monitor reporting the device offline. Sessions are recycled every `LIVE_SESSION_MAX_AGE` (AOS-CX ends them at 480 minutes) and when an update says the port/LAG layout changed. One `CXSwitchAPI` (one session) per device serves the stream, resyncs and counter polls. In memory, single instance; `LIVE_MAX_CONNECTIONS` caps devices per process.

## 8d. Network Map

Drawn from each device's own LLDP/CDP neighbor table plus Discovery hosts; LLDP (and CDP on Cisco) is on by default, so nothing is configured on the switch. `topology/topology.service.js` reads over `resolveTransport(device, 'topology')`, scheduled (`TOPOLOGY_INTERVAL`, 6 h) and on demand, at most `TOPOLOGY_CONCURRENCY` devices at once.

| Source | Read |
|---|---|
| AOS-CX REST | `system/interfaces/*/lldp_neighbors`, identity from `system` |
| Junos NETCONF (CLI fallback) | `<get-lldp-neighbors-information/>`, `<get-lldp-local-info/>` |
| AOS-S SSH | `show lldp info remote-device detail`, `local-device` |
| IOS SSH | `show cdp neighbors detail`, `show lldp neighbors detail` joined with `show lldp neighbors` (older IOS names the local port only in the summary) |
| Mist | AP `lldp_stat(s)` from device stats, switch ports from `/stats/ports/search` |
| Central | `/network-monitoring/v1/topology/{site-id}` (a computed site topology, each link once) |
| Meraki | `/networks/{id}/topology/linkLayer` plus switch ports |

Cloud neighbors are read once per integration per run (`listNeighbors()`) for devices no direct transport reaches; a device its cloud reports offline is skipped and keeps its last links. Every source returns the normalized neighbor of `topology/neighbor.js`; parsers live in `topology/parsers/`.

**Storage**: `DeviceLink` (one row per local port and remote chassis/port), `DeviceTopologyState` (status `ok|skipped|unsupported|failed`, own identity, the VLAN and VXLAN snapshots), `TopologyChange` (`link.added|removed|changed`), `MapLayout` (shared positions per `all` / `site:<location>`). `link-diff.js`: a failed or skipped read never deactivates links; a device's first read records no changes; a removal and an addition on one port is one `link.changed`.

**Resolution happens when the graph is built** (`graph.js`), not when links are stored: a far end matches a device by MAC (its advertised chassis id, then `Device.macAddress`), then management IP, then an unambiguous name. The rest are ghost nodes, matched to Discovery hosts by MAC or IP so they can be imported. Links reported from both ends merge into one edge, including one end read directly and the other from its cloud.

**VLAN overlay.** The same pass reads VLAN membership, so links and VLANs come from the same moment: AOS-CX REST (`applied_vlan_*` first: a plain `vlan access` port has `vlan_mode: null`), Cisco IOS over SSH (`show interfaces status`/`trunk`, `show vlan brief`, `show ip interface brief`), Central per switch (`getSwitchVlans()`, for switches whose links come from Central), Mist (`port_mode`/`vlan_ids` from the port stats, also for a Mist EX read over NETCONF), Meraki (with its neighbors). None yet from a Junos switch without Mist or a direct AOS-S. A failed VLAN read keeps the last snapshot and sets `vlanError`. `vlan-analysis.js` gives each edge `carried`, `pruned` (both switches have the VLAN but one port drops it) and `native` mismatch, and each VLAN its devices, routing devices and islands. Unknown is never guessed: an end without data never makes a VLAN pruned or an island. Mirrored by `frontend/src/models/topology-vlans.js`.

**VXLAN overlay** (AOS-CX REST only): `getVxlanState()` reads the VTEP source, VNIs (to VLAN or VRF) and each `tunnel_endpoints` peer. `vxlan-analysis.js` matches a peer IP by VTEP source, then management IP (an IP two devices claim matches neither), and builds one tunnel per VTEP pair with a status per VNI (`carried`, `one-sided`, `down`, `unknown` when the far VTEP wasn't read). A tunnel carrying a VNI mapped to the same VLAN at both ends is an L2 path for the island search. Only static VXLAN has been seen live; EVPN peers are expected in the same table.

**Spanning tree** (AOS-CX since 0.9.1; every switch platform in 0.9.2): one per-port shape for every platform, `ports/stp.js` (`{ state, role, inconsistent[], instances[] }`; only ports blocked with a role other than Disabled, or held inconsistent by a guard; `role` null where a platform reports none). AOS-CX: `device-api/cx-stp.js` reads `stp_instances/<key>/stp_instance_ports` (the interface's `forwarding_state` stays "forwarding" while STP blocks it) during each Port Identity read and Live resync, and the Live tab follows pushed changes: one notification topic per STP instance, whose partial updates are applied to the raw tables kept from the last read (`cx-live.js` `applyStpValues()`; a switch refusing the topics is subscribed again without them). Cisco IOS (`parsers/ios-stp.js`: `show spanning-tree`, `inconsistentports`, and `show interfaces status err-disabled` because BPDU Guard err-disables the port out of spanning tree), AOS-S (`parsers/aos-s-stp.js`: `show spanning-tree instance ist`) and Junos (`parsers/junos-stp.js`: `<get-stp-interface-information/>`, or `| display xml` over SSH; a guard shows inside the role, `DIS (Bpdu-Incon)`) read it in the same session as the client tables, and the client parsers return it as `stp`. A guard can hold a port whose role reads Disabled (Junos, AOS-CX BPDU Guard), so a Disabled port counts when it is held. A reader returns `stp` as a Map when it read spanning tree and null when it didn't or the read failed; Port Identity then keeps the stored state (`port-client.service.js` `applyStp()`), and a Live resync without STP keeps each row's last value. Where the switch's own read has no STP, the cloud's counts (provider `listPortStp()`, capability `port-stp`, once per integration per run): Aruba Central's comes from the per-switch interfaces list the Network Map's VLAN read already fetches (`ports/stp-cache.js`, in memory; no call of its own; Central leaves AOS-S STP null, which is "not read"); Mist's is one unfiltered org port stats search (`parsers/mist-stp.js`, keyed by switch MAC, which Port Identity matches when the serial doesn't). A port STP holds that had no other entry (an uplink without MACs) gets one. Marked on the Ports and Live tabs. **Alert** `port.stp-inconsistent` (`ports/stp-alerts.js`): after each Port Identity read that read STP, one alert per guard-held port (Root/Loop/BPDU Guard, PVID mismatch; a backup-path block never alerts), cleared per device with `alertService.clearPortsExcept()`; a port an active STP-related cloud alarm names (`ports/alarm-ports.js`, also Meraki's `data.ports`) is left to that alarm. Each reader was built from a lab capture (2026-12-10); Meraki waits on one (ROADMAP item 3a).

## 8e. Cloud sync and status refresh

Two Bull repeatables (`jobs/device-sync.job.js`), single-attempt (the next run is the retry):
- **`syncDevices`** every `CLOUD_SYNC_INTERVAL` (1 h): the full sync (§5). Results per integration go to `CloudStatusCheck` (`recordSyncResult()`).
- **`refreshStatuses`** every `CLOUD_STATUS_INTERVAL` (5 min): `cloud-status.service.js` asks each provider for `listStatuses()` (by serial: status, last seen, IP, firmware, connection and config state) and writes only changed columns on rows that integration owns. It never creates rows, never clears a known IP or firmware, never overrides a `switch-rest` connection state, and never releases devices (Mist's status list leaves out site-less devices). It emits `device:status:update` and raises or clears `device.cloud-offline` and `device.cloud-config` (Central `Out of sync` on an online device, 10-minute settle; Mist reports no out-of-sync value).

A list that feeds sync must fail, not truncate, at a page guard, because `releaseRemovedDevices()` releases whatever a successful inventory leaves out. Mist's paging throws at 100 pages unless a caller that only adds detail passes `partialOk`.

## 8f. Cloud event streams

A provider that supports `events` offers `openEventStream(channels)`. `cloud/cloud-stream.service.js` holds one connection per such integration, reconciles every 5 minutes and after integration edits, and reconnects with backoff (5 s doubling to 5 min). In memory, single instance; `CLOUD_STREAM_ENABLED`.

**Mist** (`cloud/mist-stream.js`): the org WebSocket (`api-ws.<region>.mist.com`), one `/sites/:id/stats/devices` subscription per site. Its messages are partial stats with **no status**, and a disconnecting device just goes quiet ([`hardware/CLOUD_NOTES.md`](hardware/CLOUD_NOTES.md)). So the stream is a trigger and REST stays the source of truth: a device held offline that reports, an online device whose report expired, and every (re)connect run the §8e refresh for that integration (one at a time, at most every 30 s).

**Events**: port link changes and restarts from the stream become `DeviceEvent`s with source `cloud`; every cloud status change the refresh or sync writes is `cloud.<status>`. `recordStateIfChanged`/`recordStateOnce` give each device a starting state, and the ping monitor records `ping.online|offline` the same way; these two prefixes are the History tab's status lanes.

**Central and Meraki: none.** They deliver only by webhook to a public HTTPS endpoint (Central's alert stream is Advance tier only), so they stay on the 5-minute refresh (`ROADMAP_AND_TODO.md` item 1).

## 8g. Port Identity: wired clients on switch ports

"What is plugged into this switch port?", plus a place to record what people know about the port. Status and open work: `ROADMAP_AND_TODO.md` item 19.

**Ports and clients are different things.**
- `PortNote` belongs to the port: a label (≤ 64 characters, the future port description), location, owner, notes, a kind override, an optional expected MAC. Every save or clear is a `PortNoteRevision`.
- `PortClient` sightings are what reads see: MAC, vendor, IP, hostname, 802.1X user, the cloud's profile, VLAN, LLDP identity, sources. They come and go.
- `PortReadState` (per device and source `device-rest|ssh|cloud`): last read, last success, error, per-port summary (MAC counts, PoE, STP).

Only wired clients on switch ports are stored; uplinks and AP ports keep a count, not their clients, so rows are bounded by ports. Port names are keyed by `normalizePortName()` (`GigabitEthernet1/0/4` = `Gi1/0/4`).

**Aging** (`client-aging.js`); each successful read is a full snapshot of one device from one source:

| Situation | Result |
|---|---|
| Listed | `present` |
| Left out, port link down | `gone` (`link-down`) |
| Left out, a static port now has another MAC | `gone` (`port-reassigned`) |
| Left out, port still up | a miss; `unconfirmed` at `PORT_CLIENT_MISS_LIMIT` (2), `gone` (`omitted`) at twice that |
| Same MAC on another edge port anywhere | `gone` (`moved`) |
| Read failed or device offline | nothing changes; **stale** after twice the interval |

A switch ages a quiet MAC out of its table after about 5 minutes, so one miss proves nothing. Between reads, a `port.link.down` event ends the port's sightings. Port kinds: `uplink`, `ap`, `static`, `dynamic`, `new`, `idle`, `unused`. Gone sightings are pruned after `PORT_CLIENT_RETENTION_DAYS`, except each port's newest.

**The collector** (`port-client.service.js`, Bull `port-clients`, every `PORT_CLIENT_INTERVAL`, on/off and interval in Settings → Data collection; `POST /devices/:id/ports/read` queues one switch):
1. **Read** each switch over `resolveTransport(device, 'clients')`. A switch's own tables come in one session through `client-readers.js` `readDirect()`, one shape for every platform (MAC table required; ARP, interfaces, PoE, DHCP snooping bindings, STP best effort): AOS-CX REST `getClientTables()`; Junos NETCONF (seven RPCs incl. spanning tree, or the same with `| display xml` over SSH when NETCONF is off); AOS-S and IOS over SSH (the profile's `clients` commands). Each cloud's wired-client list is read once per integration per run.
2. **Fleet-wide MAC → IP**: an ARP entry from a switch that still sees the MAC, then DHCP snooping bindings, then ARP entries whose MAC the switch no longer sees (a router's stale entry for a moved client), then the clouds.
3. **Per switch** (`client-merge.js`, `client-aging.js`): classify ports, take presence from the switch's own MAC table when read (else the cloud), enrich, age, write.
4. **Moves**, then retention.

**Precedence.** Presence: the switch's own MAC table when it was read, else the cloud's view (Mist by `when` within the window, Central and Meraki by status). Identity (hostname, profile, user): the clouds, shown as their claim ("Aruba Central classifies this as …"). Vendor: the MAC's registered prefix (`utils/oui.js`, the bundled IEEE table), the cloud's manufacturer only for an unknown prefix; a random MAC has none.

**Failures.** A failed read changes no sighting. Each source files its error under its own `PortReadState` row. A source that wasn't tried (no IP or credential) is a note, not a failure: `client-sources.js` `clientSourcePlan()` says per switch what can be read, and Read now refuses (400) a switch with nothing to read.

## 8h. Watched devices: a second device class

A `Device` row is either network gear or a watched device (`type: endpoint`: printer, camera, server; `constants/watched-devices.js`). A watched device is only pinged; it reuses the row, and so ping, `DeviceEvent`s, History, alerts, groups and Activity, but none of the vendor abstraction:
- `isNetworkGear()` is the one test. `detectPlatform` returns `unknown` and `detectVendor` `other` for a watched row before reading any column, so a printer's model can never classify it as a switch. `resolveTransport` returns nothing for it.
- `device.service.js` `applyDeviceClass` forces vendor `other`, no platform, direct, no cloud, credential or serial on every create and update.
- **Code that handles every device decides**: network operations filter by type in the query or refuse with `CapabilityError`.
- Its alert is `device.watched-offline`, opt-in per device (`alertWhenOffline`, optional `alertDelaySeconds`); it never raises `device.offline`.
- Everything known beyond ping is read from other features' data by MAC, never collected for it (`watched-device.service.js`): where it is plugged in (`connectedTo`), its address following its MAC (`followAddresses`), its MAC when added without one (`learnMacs`), and its port moves (`recordMoves`, event `connection.moved`).

## 8i. AI access: the tool registry and the MCP server

**[On `feat/ai-mcp`, not merged.]** One set of read-only tools (`services/ai/tools/`, require `index.js`) is the only way a model reaches NetHelper's data; transports translate, the registry enforces. Today the transport is the MCP server; automation AI steps (ROADMAP item 25, phases 2-3) will call the same registry in process.
- **A tool** declares a data class (`constants/ai.js`: `inventory` < `network` < `identity` < `config`), a minimum role, a JSON-Schema subset for its arguments (`schema.js`; unknown arguments refused) and `run(args, ctx)`. `callTool()` hides a tool the caller can't use (the same `UNKNOWN_TOOL` as a missing one), validates arguments, resolves the caller's device scope once (`ctx.scope`: null = every device, else the devices in its groups; a deleted group matches nothing) and audits every call, refused ones too (`AuditLog` `ai.tool-call`). An unexpected error becomes a generic `FAILED`.
- **Tools read stored data only**: no tool writes, contacts a device or a cloud, or returns a credential. That is why `who_has_address` reads the inventory, Port Identity sightings, LLDP links and the last discovery scan rather than the device page's address lookup, which asks every cloud. Tools reuse the feature services (`device-history.service`, `activity.service` with a `deviceIds` scope, `ports/port-view.service`, `topology.service`), filter every row by scope, cap lists and keep results compact. A tool reading a mixed result trims it per class: `port_details` (network) lists clients and port owners only with `identity`; the Activity feed's `port` category needs `network`.
- **Scope at the edges**: a device outside the scope is "not found"; a reference to one inside another result (a neighbor, a watched device's previous switch, a blast-radius anchor) becomes its LLDP name or `{ outsideScope: true }`. `blast_radius` (`blast-radius.js`, pure) computes over the whole collected graph and then names only in-scope devices, counting the rest; a node with no links is never reported as cut off.
- **Config** leaves only through `utils/config-scrub.js` (`config_diff`): secrets become `config-redact.js` HMAC fingerprints, and a platform without rules is refused (`UNAVAILABLE`).
- **API tokens** (`ApiToken`, `api-token.service.js`): `nh_` + 32 random bytes, SHA-256 stored, shown once; role, classes and scope re-evaluated at every request (`effectiveAccess`: the lower of the token's and the owner's current role, `config` only while that is operator+). `authenticate` refuses them, so the REST API can't be reached around the classes and scope.
- **The MCP server** (`services/ai/mcp-server.js`, `@modelcontextprotocol/sdk`): `POST /mcp` behind a failed-sign-in limiter, `authenticateApiToken` and a per-token limiter (`MCP_RATE_LIMIT_MAX`/min). Stateless: each request builds its own SDK `Server` and Streamable HTTP transport (`enableJsonResponse`, no SSE, no session), with the caller's access in the handlers; GET/DELETE are 405. Tools are listed with read-only annotations; a tool error is a result with `isError` (the model reads it), an unknown or hidden tool a JSON-RPC `-32602`. Results are JSON text, and the server's instructions say device- and cloud-sourced text in them is untrusted data. Prompts (`services/ai/prompts.js`: `triage_alert`, `explain_change`) fetch nothing; they tell the model which tools to call and are listed only when the caller can use those tools. Both nginx configs and the Vite dev server forward `/mcp`. Setup: [`MCP.md`](MCP.md).

## 8j. AI automation steps: NetHelper calls a model

**[On `feat/ai-analyze` (AI Analyze and AI Investigate), not merged; held for a release after Phase 1.]** The second way in to the tool registry (§8i): an automation step calls a model in process. One provider at a time, set in Settings → AI (`AiConfig`, one row, admin only).
- **Provider client** (`services/ai/llm-client.js`): `complete({ config, model, system, user, schema })` over Anthropic's Messages API (official `@anthropic-ai/sdk`, Apache-2.0) or an OpenAI-compatible `/chat/completions` endpoint (Ollama, vLLM; axios, no redirects). The answer is structured output (`output_config.format` / `response_format` json_schema) and is checked again in code, since a local model may not honor the schema. Claude requests send `effort` and server-side refusal `fallbacks: "default"` only for models listed in `constants/ai.js` `ANTHROPIC_MODELS` as taking them; a `refusal` or `max_tokens` stop fails the call with its code. Errors are `LlmError` codes with messages that never carry the key or the prompt.
- **Usage control** (`services/ai/usage.js`): every call goes through `gate()`: the kill switch (`enabled`), daily and monthly token budgets read from the `AiUsage` ledger (per UTC day and model, so budgets survive a restart; checked before a call, so one call can overshoot by its own size), a calls-per-hour cap and a concurrency limit (in memory, single instance). Alerts `ai.budget-exhausted` (subject daily|monthly) and `ai.provider-failed` (key refused, unreachable, timeout; cleared by the next success). System Status shows `subsystems.ai`.
- **AI Analyze** (`action:ai-analyze`, `services/ai/analyze.js`): one call. Context sections (device, alert, history, activity, fleet, neighbors, config diff) are read through `callTool()` with the provider's data classes and device scope and the automation owner's role capped at operator (`via: 'automation'`, audited like MCP calls); a section the access refuses is left out and named in the run. The answer has a fixed shape: `summary`, `severity` (never above the step's `maxSeverity`), `label` (one of the step's own labels), `findings`, `confidence`. The system prompt says data inside `<data>` is untrusted and the model takes no action; the step has no tools to call. A cooldown per (automation, step, device) holds a repeat run (`StepHeld`, status `held`: its branch stops, the run does not fail). Run history keeps the answer, model, tokens and the names/sizes of the sections sent, never the data itself (run history is readable by viewers); each call is also an `AuditLog` `ai.llm-call`.
- **AI Investigate** (`action:ai-investigate`, `services/ai/investigate.js`): a bounded agent loop. The model gets the prompt, the run (device, alert, config change, by id) and `visibleTools()` for the same access as Analyze; `llm-client.js` `conversation()` carries the exchange for both providers (Claude: `tool_choice` auto, since forcing a tool is refused, provider messages appended unchanged so thinking blocks go back as returned, top-level prompt caching; OpenAI-compatible: function tools and `tool` messages). NetHelper runs each requested tool through `callTool()` (at most `MAX_CALLS_PER_TURN` a round, each result cut at `MAX_RESULT_CHARS`, all results of a run within the provider's `maxContextChars`; a refused or unknown tool is an error result, not a failure), until the model stops asking or a limit ends it: the step's rounds, its run token budget or time limit at `SOFT_LIMIT` (80%), or the data cap. A closing call (`tool_choice` none, the answer schema) returns `report` plus Analyze's verdict, clamped the same way. The step holds one concurrency slot for the run; `usage.admit()` re-reads Settings → AI before every further call, so the kill switch, budgets and hourly cap stop it between calls; the run's cancel and the hard time limit abort the call in flight. Run history: the answer, the report, tokens, calls, rounds, `stoppedBy` and the tool trail (names, result sizes, error codes; never arguments or results); one `ai.llm-call` audit row per step, plus each tool call's own.
- **Engine** (`services/automation/engine.js`): a node may declare `output(config)` (its answer goes to `ctx.steps[key]`), `exposes(result)` and `reads(config)`; validation refuses duplicate answer names and a reader that does not come after its producer. Templates take `{{steps.<key>.<field>}}` (a list renders one `- item` per line), and `condition:step-output` compares severity/confidence by rank and label/summary as text.
- **User Approval** (`condition:user-approval`, `services/automation/approvals.js`; phase 4a): the node throws `StepWaiting` (`errors.js`); the engine records the step `waiting`, lets other branches finish, and returns status `waiting` with `state` (`ctx.steps`, the connections taken by key, the results). The job (`jobs/automation.job.js`) sets the Execution `waiting` (only if still `running`: a cancel during the pass wins) and `approvals.request()` writes one `AutomationApproval` per waiting step with the state, the alert id, the config change and a snapshot of the graph (never returned by the API: it can hold `enc:` header values), queues a delayed `approval-expire` job and sends the optional channel notice. `decide()` (role ≥ the step's `minRole`, first decision wins via a conditional update, audited) and `expire()` queue `resume`, which claims the run (`waiting` → `running`), reloads the device from the Execution (merge-safe) and runs the snapshot with `{ resume, decisions }`: finished steps keep their results, a decided approval takes true (approved) or false (rejected, expired) and records `detail` (who, when, note), everything else runs as usual; another approval still undecided pauses the run again. Socket events `automation:waiting`, `automation:resumed`, `automation:approval` (`requested` | `decided` | `cancelled`).
- **Proposed actions** (`services/ai/actions.js`; phase 4b): an AI step's `proposals` config (from `AI_ACTIONS`: `acknowledge-alert`, `read-ports`, `backup`) adds a `proposals` array to the answer schema and a `<proposals>` block to the prompt. `normalizeAnswer` keeps allowed actions (at most 3); `resolve()` turns each target (device name/id/IP/serial through the tools' `resolveDevice` under the Settings → AI scope, or an open alert in scope; empty = the run's device/alert) into `{ action, deviceId|alertId, targetName, reason }` or drops it with `why` (`proposalsDropped`). Exposed as `proposals` (lines), `proposalCount` (a Step Output number field) and `actions` (structured, read by the next step). `action:ai-carry-out` (`gated: config.step`) runs them: `engine.js` `validateGates()` cuts the true outputs of the enabled, non-`continueOnError` User Approval steps that come after the AI step and refuses the graph if the step is still reachable from the trigger; at run time `carryOut()` needs an approved decision in `ctx.decisions`, the owner still operator+, the target still in the current scope, then acts (`alertService.acknowledge` as the automation, `ports/read-now.js` `queueReadNow()` shared with the Ports tab's Read now, `configBackupService.backupDeviceOutcome`) and audits each (`ai.action`, with `approvedBy`); one failure fails the step after the rest ran.
- **Ask panel** (`services/ai/ask.service.js`, `routes/ai.routes.js`; phase 4c): `POST /api/v1/ai/ask` (every role reaches it; `AiConfig.askMinRole` off|viewer|operator|admin decides, 403 otherwise; one running question per user, 409) answers in process after the 202 with the shared Investigate loop (`investigate.js` `newInvestigation()` + `runLoop()`, also used by the automation step): `access` = the asker's own role (not capped) with Settings → AI's data classes and device scope, tool calls audited as the user (`via: 'ask'`), fixed limits `AI_ASK` (8 rounds, 150k tokens, 3 min), the same `usage.gate()` budgets/cap/concurrency and `admit()` before each further call. The brief carries the question, up to 6 earlier Q&A pairs from the client (text, answers cut), and the device page the panel was opened on. Answer schema `{ answer, confidence }`. Progress (`ai:ask:progress`, tool name and round) and the result (`ai:ask:done`) go to the user's own socket room `user:<id>` (joined on connect); `GET /ai/ask/:id` returns the same for `KEEP_MINUTES` (in memory, single instance); `DELETE /ai/ask/:id` stops it (aborts the call in flight). One `ai.llm-call` row (entity `Ask`) per question with its length, never its text.
- **Pseudonymizing** (`services/ai/pseudonymize.js`; phase 4d): with `AiConfig.pseudonymize` (default true), a `Pseudonymizer` per run replaces MAC addresses (colon, hyphen, dotted, and bare hex under a `mac` field) and IPv4/IPv6 addresses anywhere in the text, and by field `username`/`user`/`owner` (USER) and `hostname` (HOST), with stable tokens `KIND#n`; fields matching version/firmware/model/id are left alone, as are `255.*` masks and `0.0.0.0`. Analyze pseudonymizes the sections (`gather(…, pseudo)`) and the prompt and restores the answer before `normalizeAnswer`; the shared `runLoop()` pseudonymizes the brief and every tool result, restores each tool call's arguments before `callTool()` (so the audit log and the tool see real values) and the closing answer. The system prompt gains `PROMPT_NOTE`. Run history's `ai.pseudonymized` counts each kind. Network device names are not replaced.

## 9. Risks and open questions

1. **First contact changes shapes.** Spec-built code met surprises on every platform's first real device. Not yet run on real equipment: IOS-XE, the Junos SSH fallback for config/test/polls, EVPN VXLAN, Meraki beyond one small organization (no MX, stack or template). `SUPPORT.md` has the per-feature record.
2. **Meraki is a settings snapshot, not a running-config.** The UI labels it; restore will never treat it as one.
3. **NETCONF off by default on Junos**: a fleet that never enabled it gets the CLI silently. The connection test names the transport used.
4. **Single instance.** The live monitor, alert settle timers, cloud streams, digests and run stats are in memory (`ROADMAP_AND_TODO.md` item 12).
5. **Central's API quota** misbehaved on one workspace for days (an HPE-side problem, [`hardware/CLOUD_NOTES.md`](hardware/CLOUD_NOTES.md)). NetHelper retries little and holds nothing, so a starved integration fails its runs and System Status says why.
6. **Credential model split**: direct credentials in `ApiCredential`, cloud credentials in `CloudIntegration.credentials`. Accepted.
7. **Device trust**: device SSH host keys and TLS certificates aren't pinned (`SECURITY.md`; `ROADMAP_AND_TODO.md` "Deferred past 0.9.1").

## 10. Where to start reading

| File | What it holds |
|---|---|
| `backend/src/constants/vendors.js` | Vendors, platforms, providers, regions, `TRANSPORT_MATRIX` |
| `backend/src/utils/device-platform.js` | `detectPlatform`, `detectVendor`, `isNetworkGear` |
| `backend/src/utils/transport-router.js` | `resolveTransport` and the availability helpers |
| `backend/src/services/cloud-providers/` | Base provider, factory, the three providers, the call ledger |
| `backend/src/services/device-api/`, `ssh-device.service.js` | Direct transports and SSH profiles |
| `backend/src/services/config-backup.service.js` | `pullConfig()`, the reference dispatcher |
| `backend/src/services/device.service.js` | Cloud sync, adoption, release |
| `backend/src/services/topology/`, `ports/`, `live/`, `cloud/` | §8d, §8g, §8c, §8f |
| `frontend/src/models/vendors.js` | The frontend mirror |
| `backend/src/services/ai/` | §8i: the tool registry, the MCP server, prompts |
| `backend/src/services/ai/analyze.js`, `investigate.js`, `llm-client.js`, `usage.js` | §8j: the AI Analyze and AI Investigate steps, the provider client, budgets and limits |
