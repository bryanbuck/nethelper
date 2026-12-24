# Test fixtures

A folder ending in `-live` holds **real replies**, anonymised (serials, MACs past the vendor prefix, names, IPs, descriptions; secrets fingerprinted or dropped). Top-level files are **spec-derived** from vendor documentation unless the table says otherwise. How to capture new ones: "Test fixtures from real equipment" in [`CONTRIBUTING.md`](../../../CONTRIBUTING.md#test-fixtures-from-real-equipment). What each capture taught is in [`docs/hardware/`](../../../docs/hardware/) and [`docs/MERAKI.md`](../../../docs/MERAKI.md).

## Live captures

| Path | Source | Contents | Read by |
|---|---|---|---|
| `aos-cx-live/interfaces-state.json`, `interface-counters.json`, `poe-interfaces.json`, `notifications-unplug.json` | 6200F, ML.10.16.1010, 2026-10-15 | Live tab reads, and the notification frames of a PoE phone unplugged and replugged | `live-state.test.js` |
| `aos-cx-live/lldp-neighbors.json` | same switch, 2026-10-16 | LLDP neighbors (a switch, and a Cisco phone advertising an IP as its chassis id) plus identity | `topology-parsers.test.js` |
| `aos-cx-live/firmware.json` | two switches (ML.10.16 primary, FL.10.16 secondary), 2026-11-04 | `/firmware` (`current_version`, boot images) | `firmware-images.test.js`, `device-poller.test.js` |
| `aos-cx-live/interfaces-vlans.json` | 6300F, FL.10.16.1060, 2026-11-04 | VLAN overlay reads; a plain `vlan access` port has `vlan_mode: null` | `topology-vlans.test.js` |
| `aos-cx-live/vxlan-edge0.json`, `vxlan-edge1.json` | two 6300Fs with a static VXLAN (VNI 110), 2026-11-04 | The three reads of `getVxlanState()` | `topology-vxlan.test.js` |
| `aos-cx-live/interfaces-vlans-lag.json`, `notifications-vlan-ack.json` | 6300F, FL.10.16, Central-managed, 2026-11-09 | Live tab VLAN columns: access, trunks, a LAG whose members carry no VLAN attributes; the subscribe ack | `live-state.test.js` |
| `aos-cx-live/default-route.json` | two switches (one routes), Central-managed, 2026-12-23 | The default route's next hops per VRF; the next hop's key is `""` | `topology-beyond.test.js` |
| `aos-cx-live/port-clients/` | three switches, 2026-11-12 | Interfaces, MAC table and ARP per switch (Port Identity) | `port-clients.test.js`, `port-client-service.test.js` |
| `aos-cx-live/stp-instance-ports.json` | 6300F, FL.10.16, 2026-11-30 | STP port states while Root Guard held a port | `cx-stp.test.js` |
| `aos-cx-live/stp-instance-ports-loop.json`, `stp-notifications.json` | 6300F, FL.10.16, 2026-12-10 | A loop cable (one end Backup); the notification socket's partial STP updates while BPDU Guard was set and removed | `stp-parsers.test.js` |
| `aos-s-live/stp/`, `ios-live/stp/`, `junos-live/stp/` | the same 2930F, 3560E and EX4000, 2026-12-10 | Spanning tree with a loop cable, then held by BPDU protection and Loop Guard (`show` output; Junos `get-stp-interface-information`, plus `junos-live/stp/off/`: RSTP disabled or deleted, 2026-12-11) | `stp-parsers.test.js` |
| `mist-live/stp-ports-search.json`, `central-live/stp-interfaces-loop.json` | the same EX4000 via Mist, a 6300F via Central, 2026-12-10 | STP fields only of the org port stats search and the switch interfaces list | `stp-parsers.test.js` |
| `aos-s-live/ssh-session.json` | 2930F, WC.16.11.0015, 2026-10-20, operator login | A real SSH session as received (VT100 screen); `{ "tx": … }` marks what was typed | `ssh-shell.test.js` |
| `aos-s-live/port-clients/` | same switch, 2026-11-12 | Each Port Identity `show` command after echo/prompt stripping | `port-client-parsers.test.js` |
| `junos-live/*.xml` | EX4000-12MP, 24.4R2.25, Mist-managed, 2026-10-19 | Software info, LLDP, chassis inventory and MACs (`fpc-mac-base`), a config read without `view-configuration` (`/* ACCESS-DENIED */`) | `junos-live.test.js` |
| `junos-live/port-clients/` | same switch, 2026-11-12, read-only class | The six NETCONF replies, plus `cli-*.xml`: three of them over SSH with `\| display xml` | `port-client-parsers.test.js`, `port-client-service.test.js` |
| `ios-live/` | Catalyst 3560E-24PD, IOS 15.0(1)SE2, 2026-11-11 to 12-02; the default route 2026-12-23 | `show` output: version, inventory, LLDP/CDP (also with a Cisco phone, `*-phone.txt`), interfaces, trunks, VLANs, MAC table, ARP, EtherChannel, PoE, DHCP snooping, spanning tree (empty forms), default route (`show-ip-route-default`, `-cef-default`, `-default-gateway`); `ssh-session.json`; `show-running-config-skeleton.txt` (the real header, made-up lines: the full config holds secrets) | `ssh-shell.test.js`, `device-poller.test.js`, `topology-parsers.test.js`, `topology-vlans.test.js`, `topology-beyond.test.js`, `port-client-parsers.test.js` |
| `central-live/devices.json`, `topology-*.json` | New Central, 2026-10-19 | Inventory, and site topology for three sites (`hq`: VSX pair, APs, unmanaged neighbors as `tpd_<mac>`; `branch`: gateway with port-less WAN links; `teleworker`: empty) | `cloud-neighbors.test.js`, `cloud-status.test.js` |
| `central-live/switch-2930f.json`, `switch-6300f.json` | another tenant, 2026-11-04 | `{ interfaces, vlans }`: the reads of `getSwitchVlans()` (the 6300F is the one in `aos-cx-live/interfaces-vlans.json`) | `topology-vlans.test.js` |
| `central-live/clients.json` | 2026-11-12 | The client list Port Identity and the address lookup read | `port-clients.test.js`, `port-client-service.test.js` |
| `central-devices.json`, `central-scope.json` | New Central, 2026-10-16 | Inventory shape; config scopes (`scopeMapsText` stays raw text: `scope-id` exceeds 2^53) | `cloud-providers.test.js` |
| `mist-live/` | one org (AP33, EX4000-12MP), 2026-10-19 | Inventory and stats offline and `*-online`, scopes, port stats, device events, `neighbors-*.json` (one run, ids consistent with each other), `stream-stats-devices.json` (75 s of the org WebSocket), wired clients | `cloud-providers.test.js`, `cloud-neighbors.test.js`, `cloud-status.test.js`, `cloud-stream.test.js`, `port-clients.test.js`, `topology-vlans.test.js` |
| `meraki-live/` | one organization (MS, MR), 2026-12-01 | Organizations, inventory, devices and availabilities, networks, switch ports and discovery, link layer, alerts; no client data | `meraki-live.test.js` |

## Spec-derived

| Path | From | Why it stays |
|---|---|---|
| `aos-cx-vlans.json` | AOS-CX 10.10 REST schema | Reference attributes in three shapes (URI, id map, expanded object) |
| `mist-inventory.json`, `mist-stats.json`, `mist-scope.json` | Mist OpenAPI spec, field names checked against `mist-live/` | Cases the live org lacks: a connected switch, an unassigned gateway, several sites |
| `meraki-spec.json` | Meraki OpenAPI spec v1.76 | Product types and sections the live organization lacks (appliances, templates) |

Rows a lab switch didn't have (LAG members, a port delivering PoE on some platforms, DHCP bindings, non-ELS Junos names) are added by hand inside the tests, marked spec-derived there.
