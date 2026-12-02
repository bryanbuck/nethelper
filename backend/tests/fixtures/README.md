# Test fixtures

`central-devices.json` follows the shape of a **live** New Central
`network-monitoring/v1alpha1/devices` response (captured 2026-10-16, values
anonymised). It replaced a spec-derived fixture that turned out to be wrong:
the live API sends `serialNumber`, `status` `ONLINE`/`OFFLINE`, `lastSeenAt`
(ISO, null while online) and `uptimeInMillis`, and rejects filters on `serial`.

`mist-live/` holds **live** captures from a Mist org (2026-10-19, `api.ac2.mist.com`),
anonymised by `scripts/probe-cloud.js` (serials, MACs, ids, org name, claim
codes, public IPs, locations; secrets were already fingerprinted). The org has
one site, an AP33 and an EX4000-12MP, both powered off, so the stats show the
last-known state (`status: disconnected`, stale `ip`/`uptime`). What first
contact taught: inventory has `connected` and `version` but no last-seen time
(stats have `last_seen`); `config_status` only comes back when `fields` asks
for it; an org token's `/self` has a `name`, not an email; switches carry
`mist_configured` on their device object; WLANs carry a presigned S3
`portal_template_url` that changes on every read. `stats-devices-allfields.json`
(`fields=*`) keeps the AP's `lldp_stat` and the switch's LLDP `clients` for the
cloud-neighbor work. The `*-online.json` files are the same org minutes after
both devices were powered on: `inventory-online.json` (`connected: true`),
`stats-devices-allfields-online.json` (`status: connected`, fresh `last_seen`),
`stats-ports-search-online.json` (`/stats/ports/search`: per-port state, with
`neighbor_mac`/`neighbor_system_name`/`neighbor_port_desc` from LLDP) and
`device-events-online.json` (`/devices/events/search`: `SW_RESTARTED`,
`SW_CONNECTED`, `AP_RESTARTED` with `reason: power_cycle`, ...), the inputs for
cloud neighbors and cloud events. The `neighbors-*.json` files come from one
later run (so their anonymised ids line up with each other, not with the files
above): inventory, `/stats/devices` with the neighbor `fields` list, and
`/stats/ports/search`, with the AP on the EX's `mge-0/0/0`; an AP33's
`lldp_stats` is keyed by `""` (its only port). `stream-stats-devices.json` is
75 seconds of the org's WebSocket stream (`probe-cloud.js --stream
'/sites/{site}/stats/devices'`, both devices online): the subscribe ack, then
partial stats as Mist sends them (`data` was a JSON string, parsed here):
one switch message (serial, uptime, `if_stat`), two AP messages keyed by MAC
with no serial (`port_stat`; uptime/version), each with `_ttl: 190` and none
with a `status`.

`central-live/` holds **live** New Central captures from one run (2026-10-19,
anonymised the same way): the `network-monitoring/v1alpha1/devices` list and
`network-monitoring/v1/topology/{site-id}` for three sites (`topology-hq.json`:
VSX core pair, APs, an AOS-S switch, unmanaged LLDP neighbors under `tpd_<mac>`
serials; `topology-branch.json`: a gateway whose WAN uplinks are port-less
links to `Internet`/`LTE` pseudo-devices, and an offline switch still listing
its last link; `topology-teleworker.json`: empty, the site's only AP offline).
Topology is served only on `v1`; `v1alpha1` returns 404.
`central-live/switch-2930f.json` and `switch-6300f.json` (2026-11-04, a
different tenant, anonymised by `probe-cloud.js`) are `{ interfaces, vlans }`
from `network-monitoring/v1/switches/{serial}/interfaces` and `/vlans`, the
two reads of `getSwitchVlans()` (also `v1` only). The 6300F is the switch in
`aos-cx-live/interfaces-vlans.json`, so the two sources can be compared.

`junos-live/` holds **real** NETCONF replies from the same EX4000-12MP (Junos
24.4R2.25, Mist-managed, 2026-10-19), with MACs, serials and CLEI codes
anonymised: `<get-software-information/>`, `<get-lldp-neighbors-information/>`
(brief style: the far end's port arrives as `lldp-remote-port-description`
only), `<get-lldp-local-info/>`, `<get-chassis-inventory/>`,
`<get-chassis-mac-addresses/>` (the base MAC is `fpc-mac-base`, not the spec's
`public-base-address`) and a committed set-format config read by an account
without `view-configuration`, which Junos answers with `/* ACCESS-DENIED */`
placeholders rather than an error. `tests/unit/junos-live.test.js` runs
`JunosAPI` over them.

`mist-inventory.json`, `mist-stats.json` and `mist-scope.json` are older
spec-derived fixtures, kept for cases the live org doesn't have (a connected
switch, an unassigned gateway, several sites). Their field names were checked
against the live captures.

`central-scope.json` follows **live** New Central `network-config/v1alpha1`
responses (captured 2026-10-16, values anonymised). `scopeMapsText` is kept as
raw text because Central sends `scope-id` as a JSON number above 2^53; the
test parses it the way the provider does.

`aos-cx-live/` is different: trimmed **real captures** from an Aruba 6200F on
ML.10.16.1010 (2026-10-15), with port descriptions anonymised. They are the
REST responses behind `CXSwitchAPI.getPortState()` / `getInterfaceCounters()`
and the notification frames of a PoE phone being unplugged and replugged. See
`docs/hardware/AOS_CX_NOTES.md`.
`aos-cx-live/lldp-neighbors.json` is a trimmed real capture from the same switch
on 2026-10-16: `GET system/interfaces/*/lldp_neighbors?depth=2` (organizational
TLVs dropped, domain name anonymised) plus `GET system?attributes=hostname,system_mac`.
It holds a switch neighbor (chassis id = system MAC) and a Cisco phone that
advertises an IP as its chassis id. The Junos, AOS-S and IOS neighbor outputs in
`tests/unit/topology-parsers.test.js` are spec-derived, not captures.

`aos-s-live/ssh-session.json` is a **real SSH session** with an Aruba 2930F on
WC.16.11.0015 (2026-10-20, operator login), IPs and MACs anonymised: the
chunks as received, with `{ "tx": … }` marking what was typed (`no page`,
`show version`, `show lldp info local-device`, `show lldp info remote-device
detail`). The CLI draws a VT100 screen, so prompts and echoes arrive between
cursor moves; `tests/unit/ssh-shell.test.js` replays it. See
`docs/hardware/AOS_S_NOTES.md`.

`aos-cx-vlans.json` is **spec-derived** (AOS-CX 10.10 REST schema), not a
capture: the two reads behind the Network Map's VLAN overlay
(`system/vlans` and the interfaces' `vlan_mode`/`vlan_tag`/`vlan_trunks`/LAG
`interfaces`/`ip4_address`). Reference attributes appear in three shapes on
purpose (URI, id map, expanded object) because the live shape at `depth=2` is
unconfirmed at the time. `aos-cx-live/interfaces-vlans.json` is the **live**
counterpart (6300F, FL.10.16.1060, 2026-11-04, `{ interfaces, vlans }`): references
are id maps, and a port set with only `vlan access <n>` has `vlan_mode: null`, so
the parser reads `applied_vlan_*` first.

`aos-cx-live/interfaces-vlans-lag.json` and `notifications-vlan-ack.json` are
**live** captures from a third 6300F (FL.10.16, Central-managed, 2026-11-09,
descriptions anonymised): the interfaces read behind the Live tab's VLAN columns
(an access port, two trunks, and `lag3` whose members 1/1/15-16 carry no VLAN
attributes of their own), and the subscribe ack for per-port and LAG topics with
the description and VLAN attributes.

`aos-cx-live/vxlan-edge0.json` / `vxlan-edge1.json` are **live** captures of two
6300Fs (FL.10.16.1060, 2026-11-04) joined by a static VXLAN (VNI 110 ↔ VLAN 110,
loopback0 sources 10.15.20.20 / 10.15.20.25): `{ interfaces, vnis,
tunnelEndpoints: { vxlan1 } }`, the three reads of `getVxlanState()`.

`meraki-spec.json` is **spec-derived, not a live capture**: reply shapes from
the examples in Cisco's Meraki Dashboard API OpenAPI spec (v1.76, read
2026-11-10), with values made consistent across endpoints. The Meraki provider
is a preview that has not met a live organization (`docs/MERAKI.md`); when it
does, `probe-cloud.js` captures go in `meraki-live/` and this file is replaced.

`ios-live/` holds **live** captures from a Catalyst WS-C3560E-24PD-S on IOS
15.0(1)SE2 (2026-11-11, privilege-15 login; serials, MACs, names and IPs
anonymised, port descriptions replaced): `show version`, `show inventory`, the
LLDP detail and summary (the detail has no `Local Intf` line on this release),
an empty-table `show cdp neighbors`, `show interfaces status` and
`show power inline` (for the live-state work, unused so far), and
`ssh-session.json`, the start of a real session (command echo one character
per chunk), replayed by `tests/unit/ssh-shell.test.js`.
`show-running-config-skeleton.txt` is the real header and first lines of the
config followed by a few made-up lines: the full config holds secrets and is
not kept. See `docs/hardware/IOS_NOTES.md`.

`aos-s-live/port-clients/` (2930F, WC.16.11, an operator login, 2026-11-12) and
`junos-live/port-clients/` (EX4000-12MP, 24.4R2, a read-only class, 2026-11-12)
are the **live** Port Identity tables: for AOS-S the output of each `show`
command after the shell's echo and prompt were stripped, for Junos the six
NETCONF replies plus three of the same tables from the CLI with
`| display xml` (`cli-*.xml`, the SSH fallback). MACs keep their vendor prefix
and have the rest replaced; private IPs are remapped. Neither switch had a LAG,
a port delivering PoE or a DHCP snooping binding, so the tests add those rows
by hand (marked spec-derived). The Cisco IOS client tables in
`tests/unit/port-client-parsers.test.js` are **spec-derived** except
`ios-live/show-interfaces-status.txt` and `show-power-inline.txt`.
