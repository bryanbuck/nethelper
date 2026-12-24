# Cisco IOS over SSH: facts from real hardware

Observed on a Catalyst WS-C3560E-24PD-S, IOS 15.0(1)SE2 (`C3560E-UNIVERSALK9-M`), directly managed, 2026-11-11. NetHelper reaches IOS and IOS-XE only over the SSH CLI (`services/ssh-device.service.js`, profile `ios-xe`, which serves both: the commands are the same from IOS 12.2 to IOS-XE 17). Captures are in `backend/tests/fixtures/ios-live/`, including a replay of a real session (`ssh-session.json`).

Not yet seen on hardware: IOS-XE, a login at privilege 2–14, a stack; those parts follow Cisco's command reference. Port Identity, the VLAN overlay, discovery, the whole UI path (import, test, backup, polls), `enable` from a privilege-1 login, CDP and LLDP-MED from a Cisco IP phone, and a powered PoE port were run on this switch on 2026-11-30, and DHCP snooping bindings on 2026-12-02.

## SSH

- The switch identifies as `SSH-1.99-Cisco-1.25` (SSH v1 and v2 both on) and offers only old algorithms: key exchange `diffie-hellman-group-exchange-sha1`, `diffie-hellman-group14-sha1`, `diffie-hellman-group1-sha1`; host key `ssh-rsa`; ciphers `aes128-cbc`, `3des-cbc`, `aes192-cbc`, `aes256-cbc`; MACs `hmac-sha1`, `hmac-md5`. NetHelper's list already had what it needs: the session negotiated `diffie-hellman-group14-sha1`, `ssh-rsa`, `aes128-cbc`, `hmac-sha1`.
- A 1024-bit RSA host key is accepted by Node 22. A current OpenSSH client refuses this switch without `-o KexAlgorithms=+diffie-hellman-group14-sha1 -o HostKeyAlgorithms=+ssh-rsa -o Ciphers=+aes128-cbc`, which is worth knowing when checking a login by hand.
- SSH needs a crypto image (`K9` in the image name), an RSA key (`crypto key generate rsa`) and `login local` or AAA on the vty lines. An image without crypto has only Telnet, which NetHelper doesn't speak.

## The CLI

- The first prompt arrives as `\r\nSwitch1#` with no banner. The echo of each typed command comes back one character per chunk; output and the next prompt follow in one piece. The prompt-driven shell handles it unchanged.
- `terminal length 0` turns paging off for the session and prints nothing.
- A privilege-15 login lands at `Switch1#` (`show privilege`: `Current privilege level is 15`).

## Accounts

- **The login must reach privilege 15 to read the configuration.** Either create it there (`username nethelper privilege 15 secret …`, or the AAA equivalent), or give NetHelper the enable secret on the device credential: when the login lands at `>`, NetHelper types `enable`, answers `Password:`, and carries on at `#`. The secret is only ever typed at that prompt.
- A login at `>` without an enable secret gets `% Invalid input detected at '^' marker.` for `show running-config`; NetHelper refuses to store that as a backup and says what to change (`assertCliConfigReadable`).
- A login at privilege 2–14 that is allowed to run `show running-config` gets no error, only the commands its level may set, which is close to nothing. NetHelper refuses a config with neither a `hostname` nor an `interface` line (`assertIosConfigReadable`).
- `show version`, `show cdp …` and `show lldp …` work at `>`, so a connection test can pass for a login that can't back up.
- **Checked 2026-11-30** with a privilege-1 login (`username nh-low privilege 1 …`): with the enable secret on the credential, `show privilege` says 15 after `enable` and the config reads in full; with a wrong secret IOS asks `Password:` again and NetHelper stops with `ENABLE_REFUSED`; with no secret, `show running-config` answers `^` / `% Invalid input detected at '^' marker.` and the backup is refused with the hint (the message quotes the `%` line, not the `^` marker).
- `enable secret` beats `enable password`: a switch that already had a secret ignores a new `enable password`, and the refusal looks like a wrong secret.

## `show running-config`

The output starts with lines that are not configuration, and holds lines that change by themselves:

```
Building configuration...

Current configuration : 9219 bytes
!
! Last configuration change at 19:07:04 CST Sun Feb 28 1993 by admin
!
version 15.0
```

- `Building configuration...`, `Current configuration : N bytes`, `! Last configuration change at …`, `! NVRAM config last updated at …` (after a `write memory`), `! No configuration change since last restart`, and `ntp clock-period N` (older IOS adjusts it without anyone touching the config) are dropped by `cleanIosConfig()` (`utils/ios-cli.js`) before the text is stored and hashed. Without that every backup would count as a change. Two reads of the unchanged 3560E are byte-identical.
- The stored text starts at `version 15.0` and ends at `end`, and can be pasted back.
- The config carries secrets (type 5/7 passwords, SNMP communities), like every other platform's; backup contents stay operator/admin only.

## `show version`

- First line: `Cisco IOS Software, C3560E Software (C3560E-UNIVERSALK9-M), Version 15.0(1)SE2, RELEASE SOFTWARE (fc3)`. The version has parentheses, which the generic parser cut at (`15.0`); `parseShowVersion()` reads `15.0(1)SE2`.
- Identity lines: `Model number : WS-C3560E-24PD-S`, `System serial number : FDO…`, `Base ethernet MAC Address : A8:B1:D4:…`, and `Switch1 uptime is …` for the hostname. A firmware or system poll fills model, serial and MAC on the device row where they are empty.
- The `BOOTLDR:` line also has a `Version` (12.2(44r)SE3); the parser takes the first `Cisco IOS … Version`.

## Neighbors

- **`show lldp neighbors detail` has no `Local Intf:` line on this release.** Each block starts at `Chassis id:`. The local port only appears in the summary table (`show lldp neighbors`: `Device ID`, `Local Intf`, `Hold-time`, `Capability`, `Port ID`), so NetHelper reads both in one session and matches a block to its row by remote port and device name. The summary cuts a Device ID at 20 characters, so it is read by column position.
- LLDP is off by default on IOS (`lldp run` turns it on); CDP is on. With CDP on and no CDP neighbor, `show cdp neighbors detail` prints nothing at all.
- LLDP chassis ids print as `e4de.4000.2280`, port ids as the neighbor sends them (`1/1/25` from an AOS-CX switch).

## Port Identity and Network Map VLANs (run on this switch 2026-11-30)

Port Identity reads IOS in one SSH session (`services/ports/parsers/ios-clients.js`): `show mac address-table`, `show ip arp`, `show interfaces status` (fixed-width; `Vlan` is a number, `trunk` or `routed`), `show interfaces description` (the status table cuts names at 18 characters), `show etherchannel summary`, `show power inline`, `show ip dhcp snooping binding`. The topology read adds `show interfaces status`, `show interfaces trunk`, `show vlan brief` and `show ip interface brief` to the neighbor session (`services/topology/parsers/ios-vlans.js`). All of it was run through the app against this switch on 2026-11-30 (imported from a Discovery scan, uplink Te0/1 a trunk to an AOS-CX 6300F); the replies are in `backend/tests/fixtures/ios-live/` (MACs keep their vendor prefix, addresses moved to 10.0.x.x, port descriptions replaced).

- **MAC table**: `Vlan  Mac Address  Type  Ports`, with 20 `All … STATIC CPU` rows first (dropped). A MAC learned in several VLANs on the uplink is one sighting per port. Read now listed the one client on Gi0/6 with its IP from the switch's own ARP table, and marked Te0/1 the uplink.
- **ARP**: the switch's own SVI and routed-port addresses appear with age `-`.
- **EtherChannel**: `1  Po1(SD)  LACP  Gi0/23(D)  Gi0/24(D)` on one line; members map to Po1 while down.
- **DHCP snooping** off: only the header and `Total number of bindings: 0`. On (2026-12-02): `1C:17:D3:…  <ip>  561  dhcp-snooping  10  GigabitEthernet0/12`, upper-case colon MAC and the full interface name; the phone, which had no address in any table NetHelper reads, took its IP from it (`ios-live/show-ip-dhcp-snooping-binding-phone.txt`). Setup that matters: snooping only covers the VLANs named in `ip dhcp snooping vlan`, a binding appears only when a client takes a lease after it is on (re-plug it), and with no `ip dhcp snooping trust` on the uplink the switch drops the server's replies, so clients on a snooped VLAN get no lease. IOS also inserts option 82 by default; `no ip dhcp snooping information option` avoids servers and upstream switches that refuse it.
- **Trunk table**: as Cisco documents it. Te0/1 had native VLAN 1 with VLAN 1 **not** on the allowed list, so nothing is untagged on that port; the parser first reported VLAN 1 untagged (fixed). The map then flags the link's native mismatch with the 6300F, which sends VLAN 1 untagged.
- **SVIs**: `show ip interface brief` lists shut SVIs with their configured addresses (`administratively down`); five of six were. They are not counted as routed (fixed: they first were).
- **Spanning tree**: this switch arrived with `spanning-tree mode mst` and CIST priority 4096 from an earlier life, and its BPDUs took the root role (an outage, 2026-11-12) until Root Guard on the 6300F held the port (2026-11-30). `spanning-tree vlan … priority` has no effect in MST mode; `spanning-tree mst 0 priority 61440` did. `show spanning-tree summary`, `inconsistentports` and `blockedports` are captured for a later STP chip.
- **A Cisco IP Phone 9971 on Gi0/12** (2026-11-30): `show power inline` `Gi0/12 auto on 14.4 IP Phone 9971 4 15.4` (delivering, class 4); CDP names it `SEP<mac>` with platform, address and capabilities `Host Phone`; LLDP-MED adds a block whose `System Name` carries the domain (`SEP<mac>.example.local`) while the summary's Device ID drops it, so the detail-to-summary join also matches the name without its domain (fixed: the block had no local port). Gi0/12 was still a trunk from an earlier use (native 1, VLAN 1 not allowed), so the switch dropped the phone's untagged frames and learned no MAC: the Ports tab shows the PoE chip and the CDP neighbor with no client, which is the truth.

## Default route (2026-12-23)

Read in the neighbor session for the map's way out (`services/topology/parsers/ios-routes.js`, fixtures `ios-live/show-ip-*-default*.txt`). `ip routing` on, one static default route:

- `show ip route 0.0.0.0` lists each next hop under `Routing Descriptor Blocks:` (`  * 10.0.0.1`). A static route to an address names **no interface** there; `show ip cef 0.0.0.0/0` does (`  nexthop 10.0.0.1 Vlan10`).
- `show ip default-gateway` answers a bare address, `0.0.0.0` when none is set. `show ip redirects` says `Default gateway is not set`.
- `show ip route vrf * 0.0.0.0` is accepted and gives the same reply when there is one table. What it prints with several has not been seen, so only the global table is read.

## Spanning tree per port (2026-12-10)

MST, a loop cable between Gi0/5 and Gi0/6. Read in the Port Identity session (`parsers/ios-stp.js`, fixtures `ios-live/stp/`):

- `show spanning-tree` prints one table per instance (`MST0`, or `VLAN0010` per VLAN under PVST). The loop's far end is `Gi0/6  Back BLK 20000  128.6  P2p`.
- **Loop Guard** shows as `Gi0/6  Desg BKN*20000  128.6  P2p *LOOP_Inc`: state `BKN*` (broken) runs straight into the cost column, and the reason is a `*…_Inc` flag at the end (`*ROOT_Inc`, `*BPDU_Inc` per Cisco). `show spanning-tree inconsistentports` lists it as `MST0  GigabitEthernet0/6  Loop Inconsistent`; `blockedports` lists it too.
- **BPDU Guard err-disables the port**: it leaves spanning tree entirely (no row, no inconsistent entry). Only `show interfaces status err-disabled` names it: `Gi0/6  err-disabled bpduguard`. Other err-disable reasons (port security, link flap) are not spanning tree's and are ignored.
- `show spanning-tree` with spanning tree off answers `No spanning tree instance exists.`

## What IOS does not have

Classic IOS (this switch, and the 2960/3560/3750 families) has no NETCONF-YANG, RESTCONF or gNMI: those start with IOS-XE 16.x on Catalyst 3650/3850/9000 and are off until configured. SSH is the one transport every release shares.
