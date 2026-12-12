# Junos: facts from real hardware

Observed on an EX4000-12MP, Junos 24.4R2.25, managed by Mist, reached over NETCONF with a read-only login class (no `view-configuration`). Captures are in `backend/tests/fixtures/junos-live/`.

## First contact: NETCONF, identity, configuration (2026-10-19)

- NETCONF on port 830 worked as built: the `<hello>` is always `]]>]]>`-terminated, then chunked framing once both sides advertise `base:1.1`. `<get-software-information/>` and the LLDP RPCs parsed unchanged.
- The chassis MAC is `fpc-mac-base` per FPC, not `public-base-address`.
- A login class without `view-configuration` gets a committed config made of `/* ACCESS-DENIED */` placeholders, not an RPC error, so a "successful" read held nothing. `assertJunosConfigReadable` refuses such a read; a Mist-managed switch then falls back to Mist's copy with a warning.
- With `view-configuration`, the full read worked (5.5 KB `set` config, byte-stable on a repeat). Junos still withholds `scripts`, `event-options`, `secret` and `extension-service` from such an account; a partly withheld read is kept and the backup's warning names them.
- Config is read from the `committed` database (the default `candidate` would capture uncommitted edits).

## MAC, ARP and port tables (Port Identity, 2026-11-12)

Six RPCs in one NETCONF session, about a second in total; parser `services/ports/parsers/junos-clients.js`, fixtures in `junos-live/port-clients/`.

- `<get-ethernet-switching-table-information/>` (ELS) groups entries per VLAN in `l2ng-l2ald-mac-entry-vlan`, and each group carries `l2ng-l2-vlan-id`. The VLAN id is there, so no VLAN-name lookup is needed. An entry has `l2ng-l2-mac-address`, `l2ng-l2-mac-flags` (`D` = dynamic) and `l2ng-l2-mac-logical-interface` (`ge-0/0/11.0`: the unit is dropped to get the port).
- `<get-arp-table-information><no-resolve/>` names the interface as `irb.0 [ge-0/0/11.0]`: the physical port is inside the brackets. Leaf values arrive on their own lines (newline, value, newline), so they are trimmed.
- `<get-interface-information><terse/>` lists every interface, including internal ones (`gr-0/0/0`, `pfe-0/0/0`, `pfh-0/0/0`, `vme`, `irb`). Only `ge-`, `xe-`, `et-`, `mge-`, `fe-` and `aeN` are switch ports.
- `<get-interface-information><descriptions/>` returns only interfaces that have a description (on this switch just `irb.0`, as a logical interface), so it is small.
- `<get-poe-interface-information/>` has one `interface-information` per PoE port inside `<poe>`: `interface-status` (`OFF`, `ON`), `interface-power` (`0.0W`), `interface-class` (`not-applicable` when nothing is powered).
- `<get-dhcp-security-binding/>` is the RPC behind `show dhcp-security binding`; with no bindings it returns an empty `dhcp-security-entries`.
- **The read-only class can run all six.** None needs `view-configuration`.
- **The SSH fallback returns the same XML.** `show ethernet-switching table | display xml` (and the other five) print the same elements, indented, inside `<rpc-reply>` with a `<cli><banner>` at the end. One parser reads both. The same account could open the CLI over SSH.
- Not seen on this switch: an aggregated Ethernet bundle (`ae-bundle-name`), a port delivering PoE, a binding row, and the older non-ELS element names. Those follow Juniper's documentation.

## Spanning tree per port (2026-12-10)

RSTP (Mist's default), a loop cable between ge-0/0/6 and ge-0/0/7. A seventh RPC in the same session, `<get-stp-interface-information/>` (`show spanning-tree interface | display xml` over SSH, same XML), parsed by `parsers/junos-stp.js`, fixtures `junos-live/stp/`:

- One `stp-instance` per instance, `stp-interface-entry` per port: `interface-name`, `port-state` (`FWD`/`BLK`), `port-role` (`DESG`/`ROOT`/`ALT`/`BKUP`/`DIS`). The loop's far end is `BLK`, `BKUP`.
- **BPDU protection** (Mist's port profile with BPDU guard: `rstp bpdu-block-on-edge` on an edge port) shows inside the role: `<port-role>DIS (Bpdu-Incon)</port-role>`, state `BLK`. The detail form says `Disabled (Bpdu-Inconsistent)`. A plain down port is `DIS` with no reason.
- **Spanning tree off** (2026-12-11, Mist Additional CLI `set protocols rstp disable`, then `delete protocols rstp`): both `<get-stp-interface-information/>` and `<get-stp-bridge-information/>` answer `<output>Spanning-tree is not enabled at global level.</output>`, not an rpc-error. Parsed as a read with no ports held (fixture `junos-live/stp/off/`).
- `get-ethernet-switching-interface-details` also has a per-VLAN `l2iff-interface-vlan-member-stp-state` (`Forwarding`/`Discarding`); not needed.
- The same NETCONF login as the client tables runs it.

## NETCONF turned off (2026-11-29)

Same switch, after `delete system services netconf`: port 830 refuses the connection (`ECONNREFUSED`) at once. NetHelper had expected the other signal, SSH on port 22 accepting the login and refusing the `netconf` subsystem, so it took the refusal for an unreachable switch and never fell back to the SSH CLI (Port Identity, polls, topology), and the config backup reported a NETCONF failure instead of "not enabled". `NetconfClient.connect()` now treats a refused NETCONF port (any port but 22) as `NETCONF_UNAVAILABLE`, the code every caller already falls back on. A refused port 22, or an unreachable host, is still a failure.
