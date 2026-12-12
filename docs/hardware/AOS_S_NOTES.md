# AOS-S (ArubaOS-Switch) over SSH: facts from real hardware

Observed on an Aruba 2930F (JL258A), firmware WC.16.11.0015, directly managed (not under Central), 2026-10-20. NetHelper reaches AOS-S only over the SSH CLI (`services/ssh-device.service.js`, profile `aos-s`). A replay of a real session is in `backend/tests/fixtures/aos-s-live/ssh-session.json`.

## The CLI draws a screen

- After login the switch shows the banner, then `Press any key to continue`; NetHelper sends a newline.
- The CLI is a VT100 screen, not a line stream. The prompt (`Lab-Core> ` or `Lab-Core# `) and the echo of each typed command arrive between cursor-position sequences (`ESC[24;1H`, `ESC[24;11H`, …), with **no newline before the prompt**. Stripping the escapes alone glues the echo to the prompt (`no pageLab-Core>`), and a driver waiting for a prompt on its own line never sees one.
- A long command's echo is wrapped into 10-character pieces, each placed by a cursor move: `show lldp ` / `info remot` / `e-device d` / `etail`.
- The screen also repositions after ordinary line breaks when it scrolls (24 lines). Turning those moves into newlines would scatter blank lines through a config, at places that differ between runs.
- `cleanTerminal()` therefore treats a cursor move as a line break only when the text isn't already at the start of a line, and ignores a move at the very end (it just parks the cursor). `stripEcho()` joins a wrapped echo. With that, two backups of an unchanged switch are byte-identical.
- It also asks the terminal for its cursor position (`ESC[6n`). NetHelper doesn't answer, and the switch carries on.
- **`show running-config` wraps long lines at the terminal width** (Lab-Core, 2026-12-12): at ssh2's default 80 columns a line over 78 characters continues on the next line, indented by one space (contexts indent by three), e.g. `password manager user-name "admin" sha1` / ` "<hash>"`, or a prefix-list's ` le 24`. With a 250-column terminal the same config has no continuations and lines up to 90 characters. The config read therefore opens a 1000-column terminal (profile `configCols`); other reads keep 80 columns, which their parsers were captured at. The config starts with a `Running configuration:` line and a blank line, which NetHelper drops (`configHeader`), like AOS-CX's `Current configuration:`. Backups taken before 0.9.2-beta.2 are wrapped; the config scrubber joins one-space continuations before scrubbing.

## Accounts

- **Under Aruba Central** (Lab-Core, 2930F WC.16.11, 2026-12-12): SSH sign-in and `show running-config` with a manager login work as on a directly managed switch. NetHelper reads it only with the per-switch opt-in Back up its config over SSH (`Device.sshConfigBackup`).

- **An operator login can't read the configuration.** `show running-config` answers `Invalid input: running-config`. Use an account with manager rights. NetHelper refuses an error-only read instead of storing it as a backup (`assertCliConfigReadable`).
- `show version`, `show lldp info …` and `no page` work as an operator.

- The Port Identity tables (`show mac-address`, `show arp`, `show interfaces status`, `show name`, `show trunks`, `show power-over-ethernet brief`, `show dhcp-snooping binding`) all work as an operator (2026-11-12). Only the config needs manager.

## Output formats

- `show version` puts the firmware on its own line after the image stamp, and then prints `Boot ROM Version: WC.16.01.0010`. The version parser skips Boot ROM lines and prefers the `XX.nn.nn.nnnn` pattern.
- LLDP chassis IDs and MACs print as `e4de40-008080`, not the spaced form the management guide shows. `normalizeMac` handles both.
- `show lldp info remote-device detail` matches the guide's block layout (`Local Port :`, `ChassisId :`, `PortId :`, `SysName :`, …), and the parser reads it unchanged. It lists LLDP neighbors of every vendor: AOS-CX (`1/1/4`), and Junos (`ge-0/0/11`, with a MAC as its management address).

## MAC, ARP and port tables (Port Identity, 2026-11-12)

Captured from the 2930F (WC.16.11) in one SSH session as an operator; fixtures in `backend/tests/fixtures/aos-s-live/port-clients/`, parser `services/ports/parsers/aos-s-clients.js`.

- `show mac-address` is three columns: MAC (`005056-8015f9`), port, VLAN. One line per (MAC, VLAN). A MAC behind a trunk group is listed on `TrkN`.
- `show arp` is IP, MAC, type, port: the physical port, not the VLAN interface.
- `show interfaces status` gives link (`Up`/`Down`) and the untagged VLAN per port in one table (`Tagged` is `No`, a VLAN id or `multi`; a tagged-only port has `No` under Untagged). Its `Name` column is cut at 10 characters, so the whole name comes from `show name` (60 characters).
- The shell trims the first header line, so its columns don't line up with the rows. Tables are read by the dashed ruler under the header, which keeps its indent.
- `show trunks` prints its header and ruler even with no trunk groups; `show lacp` says `no LACP ports found.` and isn't needed.
- `show power-over-ethernet brief` lists only PoE ports, with `PD Pwr Draw` (`0.0 W`), `PoE Port Status` (`Searching`, `Delivering`, …) and `PLC Cls`.
- `show dhcp-snooping binding` prints its header with no rows when snooping is off or has no leases.
- Not seen on this switch: a trunk group, a port delivering PoE, a snooping binding, a stack (`1/1` port names). Those rows follow the management guide.

## Spanning tree per port (2026-12-10)

MSTP, a loop cable between ports 3 and 6. Read in the Port Identity session (`parsers/aos-s-stp.js`, fixtures `aos-s-live/stp/`):

- `show spanning-tree` (the CST table) has no Role column, and wraps its Edge column onto the next line. **`show spanning-tree instance ist`** has role and state on one line per port, plus `Root Inconsistent Ports :` and `Loop Inconsistent Ports :` lists above the table. NetHelper reads that one.
- The loop's far end: `6  100/1000T  20000  128  Backup  Blocking  <bridge>`.
- **BPDU protection** shows as state `BpduError` (the port is disabled: `show interfaces brief` says Enabled `No`). **Loop Guard** shows as state `Inconsistent`, with the port in `Loop Inconsistent Ports`.
- With spanning tree off, the command prints `STP Enabled : No`. In RPVST mode there is no IST and the command errors: NetHelper then keeps the stored state.
- The switch's Central record carries no STP for AOS-S (`stpPortState` null), so a Central-managed 2930F has STP only through the SSH opt-in.
