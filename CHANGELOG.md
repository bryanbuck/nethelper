# Changelog

All notable changes to NetHelper. Versions follow [Semantic Versioning](https://semver.org/); pre-1.0 releases may change behavior between minor versions.

## [Unreleased]

### Added
- **Config drift: does a device still run the configuration you approved?** Accept a config backup as a device's **baseline**, one device at a time or many at once, with a note. Every later backup is compared with it: the new **Drift** tab on Config Backups, and a card on the page of each device with a baseline, show **Matches**, **Drifted** (since when, how many lines, and which) or **Unknown** (no recent backup to compare). A drifted device opens an alert, which clears when a backup matches again or you accept the change. Who approved what is kept, and shows in Activity. Software version lines and other text that changes by itself are ignored; defaults that a firmware upgrade adds are not, so accept a new baseline after an upgrade. It is optional: nothing is compared, and nothing alerts, until you set a baseline. Viewers see the states, not the configuration. NetHelper only reads: it never puts a configuration back.

### Changed
- **Backup retention keeps a device's baseline**, whatever its age, besides its newest backup. A baseline can't be deleted until you accept another or remove it.
- **The Ports tab says when NetHelper can't sign in to the switch, and how to fix it.** A banner names the problem: no device credential linked, no IP address, or a username, password or enable secret the switch refused. Its buttons link a credential or edit the one in use, and the switch is read again once that is saved. When only its cloud still reports the connected devices, the banner and the chip say so, instead of a green **Read**. **Read now** also names only what is missing.
- **NetHelper runs on Node.js 24.** The Docker images bring it with them. On bare metal nothing breaks if you stay on Node 22 for now, but it gets no security fixes after 2027-04-30, and a later release will require 24.
- **Updated libraries**, among them the SSH library (ssh2 2.0) and the web app's state library (Pinia 4).

### Fixed
- **Comparing two configurations** left out removed lines that begin with dashes, such as the first line of a certificate.

### Upgrading
- **Bare metal**: to move to Node 24, run `curl -fsSL https://deb.nodesource.com/setup_24.x | bash -` and `apt install nodejs` as root, then `systemctl restart nethelper-backend`. Before or after the NetHelper upgrade, either works.

## [0.9.3] — 2026-12-27

Everything from the four 0.9.3 betas and what came after them, summed up for an install coming from 0.9.2; the beta sections in [`CHANGELOG.md`](https://github.com/bryanbuck/nethelper/blob/master/CHANGELOG.md) keep the detail. In short: reports, service checks, metrics for your monitoring tool, and a panel that says what an alert means and what to do next. It is still pre-1.0, so behavior may change between minor versions; automations remain experimental, and Cisco Meraki and the MCP server are previews. What has been tested on real equipment: [`docs/SUPPORT.md`](docs/SUPPORT.md).

### Added
- **Reports.** A new page with five reports over a week, a month, 90 days or a year, by site, group or vendor: a **network summary**, **availability**, **problems** (what keeps going wrong and how long it takes to resolve), **inventory and firmware**, and **config protection**. Every table downloads as CSV, and every report prints cleanly or saves as PDF. When a month ends its summary is saved, and the last 13 are kept to compare. Every role can read them; they hold no config text and no client identities.
- **Daily status history.** NetHelper records how long each device spends online, in warning and offline each day, for 400 days. At the upgrade, up to a month before it is filled in from the changes already logged, marked as estimated. The dashboard shows the last 30 days: availability, backups up to date, mixed firmware, and device status day by day. **Settings → Data collection** has the time zone in which report days begin.
- **Service checks: is the service answering, not only the address?** A new **Checks** page tests a TCP port, a web page (also behind a sign-in), a TLS certificate, a DNS, NTP or RADIUS server, or a service greeting such as SSH or SMTP, each on its own interval, with alerts, a latency chart and availability. A check can stand alone or belong to a watched device, and can decide that device's status when it doesn't answer ping. Network gear can't have checks for now.
- **What an alert or event means and what to do next.** Click a row in Activity, on the dashboard or on the Alerts page and a panel opens beside the list: what it means, what to check, buttons for the next step, and what NetHelper already knows around it, such as the switch port, what went down at the same moment and the last config change. Opening it contacts no device.
- **The Internet and other clouds on the Network Map.** The map shows where the network leads: WAN uplinks Aruba Central reports, and default routes read from AOS-CX, Cisco IOS and Juniper Mist. Draw your own clouds for an ISP, an MPLS network or a partner. A new **View** button sets how much the map shows.
- **Metrics for Prometheus, Zabbix and Nagios-style tools** (off until an admin turns it on in **Settings → Monitoring**). `/metrics` in the Prometheus format, `/metrics/inventory` for Zabbix discovery, and `/metrics/check` with a `check_nethelper` plugin, read with an API token of the new **Metrics** class. Tried with Prometheus; not yet with Zabbix. Guide: [`docs/METRICS.md`](docs/METRICS.md). The same tab adds "Open in" links from a device page to your other tools.
- **Response time history.** Each device's ping results are kept per hour for 90 days: a Response time lane on the History tab, and availability by month on the device's Overview.
- **System Status trends.** Charts of each cloud integration's API calls and each scheduled job's run time, up to 90 days back. Scheduled automations are listed there too.
- **Filter Activity by device group and by text.** The search box matches a device's name or IP address, a port, and the text of alerts, cloud alarms and checks. Both filters are part of the page's link, like the others. `GET /api/v1/activity` takes them as `groupId` and `q`.
- **Acknowledge offline devices from the Devices page.** They show grey instead of red until they are back, and their open offline alerts are acknowledged with them.
- **Discovery says where each MAC came from**, or why a host has none. A host matched in a cloud by its IP now gets its MAC from there.
- **Marvis alarms name their device, site and VLAN**, and link to the device.

### Changed
- **A direct device NetHelper has never observed reads Unknown**, no longer offline: one with ping turned off, or before its first ping.
- **Alerts wait for the mail server or webhook to come back.** Notifications that can't be sent because the connection is down are held for up to 24 hours and arrive as one message, each with the time it happened. Webhook digests have two new fields: `delayed`, and `at` on each alert.
- **Acknowledging an outage covers all of it**: the ping alert and the cloud's alert for the same outage are acknowledged together. The next outage alerts again.
- **Deleting a cloud integration hands its devices over** as directly managed devices watched by ping. Before, they kept the cloud's last status for good.
- **Scheduled work stopped** now also covers config backup and automation schedules.
- **More room for the content**: slimmer page headings and dashboard tiles, the Devices page's status cards in one row, and a Network Map toolbar that stays on one line. Device status is easier to see on the map.
- **Quieter logs.** An unreachable switch is logged once when it starts failing and once when it is back, and signed-in requests no longer write two lines each, one with the user's email address, at the normal log level.
- The MAC vendor table is refreshed from the IEEE registry.

### Fixed
- **NetHelper losing its own network no longer looks like every device going offline.** Pings and checks pause, devices keep their last status, reports count the time as not measured, and one alert says so: **NetHelper has no network**. It can't be detected in Docker's bridge network.
- **A device's newest config backup is never deleted for its age.** Retention by days could remove the only good copy of a device whose backups had been failing for longer than that.
- **A schedule the job scheduler can't run could keep NetHelper from starting.** Schedules such as `@weekdays` or `H 2 * * *` were accepted but could never run. They are now refused when saved, and a stored one is skipped at startup with a log line naming it.
- **An automation run cut off by a crash is no longer started again from the beginning**, which could send its notifications or web requests twice.
- **A device listed in two accounts of one cloud no longer goes offline and back at every sync**, with a false alert each time.
- **One Central alarm no longer shows up twice.** Aruba Central gives an alert a new id when it clears, so NetHelper stored it a second time and could notify about it again.
- **A device whose IP address is removed no longer keeps its last ping status** and offline alert.
- **Merging devices left references to the merged-away rows** in Port Identity, automation triggers and saved map positions.
- **Activity filters combine.** Picking a device used to switch the vendor and watched-category filters off without saying so.
- **Dashboard card trends** compared with the page's previous refresh while saying "from last hour". They now say what they show.

### Security
- Updated `ws` (two denial-of-service fixes, GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525) and `nodemailer` (email address parsing). Oversized cron expressions are refused (the `cron-parser` memory exhaustion advisory).

### Upgrading from 0.9.2
- Take a backup first (Settings → App Backup → Run now), then `./install.sh --upgrade` (Docker Compose) or `nethelper-admin upgrade` (bare metal). See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading).
- Eleven database migrations, applied automatically when the backend starts. They took seconds on a database with 47 devices.
- **Settings that were never checked are now checked at startup**: the ping monitor (`PING_MONITOR_*`), `SSH_PORT`, `NETCONF_PORT`, `SSH_CONNECT_TIMEOUT`, `SSH_COMMAND_TIMEOUT`, `DISCOVERY_SCAN_TIMEOUT`, `BACKUP_GIT_TIMEOUT_MS`, `SERVICE_LOG_LEVELS`, `DEBUG_SERVICES` and the legacy `ARUBA_CENTRAL_*`. The backend refuses to start on a value it can't use and names the variable. For example `PING_MONITOR_TIMEOUT` is in seconds (1–30), so `2000` is refused. Defaults are unchanged.
- **Offline counts may drop**, because direct devices with ping turned off now read Unknown. An automation that relied on `status = offline` to match them no longer does; `status != online` still matches them.
- **Bare metal**: the upgrade doesn't change your nginx site. To use the metrics endpoints, copy the `/metrics` location block from `deploy/nginx/nethelper.conf` into it and reload nginx. Docker Compose needs nothing.
- New optional settings, all with defaults (see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)): `METRICS_ENABLED`, `METRICS_RATE_LIMIT_MAX`, `METRICS_CHECK_RATE_LIMIT_MAX`, `METRICS_CACHE_SECONDS`, `PING_HISTORY_RETENTION_DAYS`, `SYSTEM_HISTORY_RETENTION_DAYS`, `STATUS_HISTORY_ENABLED`, `STATUS_HISTORY_RETENTION_DAYS`, `CHECKS_ENABLED`, `CHECK_SWEEP_INTERVAL`, `CHECK_CONCURRENCY`, `CHECK_EVENT_RETENTION_DAYS`.

### Upgrading from 0.9.3-beta.4
- One database migration (Central alarms stored twice are merged). The same commands with `--version 0.9.3`, or without it (a beta install moves to the newest release). New since beta.4: held notifications, NetHelper noticing its own network loss, the quieter logs, the Central alarm fix, Discovery showing the server's own MAC, and Activity's group and text filters.

## [0.9.3-beta.4] — 2026-12-24

The fourth beta of 0.9.3: a panel that says what an event or alert means and what to do next, the Internet and other clouds on the Network Map, a Problems report, acknowledging offline devices, and fixes from a review of the whole release.

### Added
- **What an event means and what to do next.** Click a row in Activity, on the dashboard or on the Alerts page and a panel opens beside the list: what the event means, what to check, buttons for the next step, and what NetHelper already knows around it. That includes whether it is still going on and how often it happened, the switch port involved, where the device is plugged in, which other devices went down at the same moment, the last config change, open alerts and what else happened around that time. Acknowledge and resolve alerts from it, step through the list, or copy a link to it. Every NetHelper alert and every Marvis alarm has its own advice; alarms NetHelper has none for get advice for their kind. Opening the panel reads stored data only and contacts no device.
- **Marvis alarms name their device, site and VLAN.** NetHelper now reads them from where Mist puts them, so these alarms link to the device. Alarms recorded earlier are completed when Mist lists them again.
- **Acknowledge offline devices from the Devices page.** Select devices, in the Network or the Watched list, and choose **Acknowledge**, or use the button on a device's page. They show grey instead of red until they are back, and their open offline alerts are acknowledged with them. It works for a device with no alert too, and can be undone.
- **A Problems report.** What keeps going wrong: the devices and sites with the most problems, what is open and for how long, how long problems usually take to acknowledge and resolve, and the alarms each cloud raised. An outage seen both by ping and by the device's cloud counts once.
- **The Internet and other clouds on the Network Map.** The map now shows where the network leads: an Internet cloud above the gateways, with a line for each WAN uplink Aruba Central reports (up, down, LTE), and a dashed line where NetHelper only worked it out, from a default route (read from AOS-CX and Cisco IOS switches and Juniper Mist). A default gateway that isn't in the inventory, such as a firewall that sends no LLDP, gets a box of its own between the cloud and the devices that route to it, with the switch port it is on when NetHelper knows it. When nothing shows that a route reaches the Internet, the line ends at "Unknown network" instead. A device's panel lists its way out: its WAN uplinks, its default route and which device that is, and the public address Mist sees it from.
- **Draw your own clouds.** For what no device reports, such as an ISP, an MPLS network or a partner: **View → Add a cloud**, or the same button on a device. It replaces the worked-out line of the devices it connects to. Admins and operators can draw them; everyone sees them.
- **View → Internet and other clouds** turns them off. Trace path, VLAN overlays and link counts never go through a cloud.

### Changed
- **Clicking an Activity row opens the panel** instead of the device's page. The underlined device name still goes to the device.
- **Acknowledging an outage covers all of it.** Acknowledging the "offline in the cloud" alert now marks the device as acknowledged, as the ping alert did, and when the cloud reports an outage you already acknowledged (or the reverse), the second alert opens acknowledged and sends no notification. It ends when the device is back, so the next outage alerts again.
- **Deleting a cloud integration hands its devices over.** They are kept as directly managed devices watched by ping, as when their cloud stops listing them, and their open cloud alerts are closed. Before, they kept the cloud's last status for good, so one that went down later read Warning instead of Offline. Adding the integration again takes them back. Turning an integration off leaves its devices as they are.

### Fixed
- **A device's newest config backup is never deleted for its age.** Retention by days could remove the only good copy of a device, or a cloud site or organization, whose backups had been failing for longer than that.
- **RADIUS checks can be paused, resumed and have alerts turned on or off in bulk.** They were skipped with "Shared secret is longer than 128 characters". Web page checks with a very long token had the same problem.
- **A failed connection no longer clears a certificate's expiry alert**, which then came back as a new one on the next good run.
- **DNS checks for a PTR record accept an IP address**, IPv4 or IPv6. They looked up the address as if it were a name and always failed.
- **A device whose IP address is removed no longer keeps its last ping status** and offline alert. It reads its cloud's status, or Unknown. Devices already in that state are corrected at the first ping sweep.
- **A device listed in two accounts of one cloud no longer goes offline and back at every sync**, with a false "offline in the cloud" alert each time. It is now taken from the account that sees it online.
- **An automation run cut off by a crash is no longer started again from the beginning**, which could send its notifications or web requests twice. It is marked failed as interrupted within about a minute, instead of reading as running for up to a day.
- **A service check whose device was deleted can be paused and changed in bulk** when it was the one deciding that device's status. So can one whose watched device became network gear, and that device's status follows at once.

### Upgrading
- One database migration (clouds on the Network Map), applied automatically when the backend starts.

## [0.9.3-beta.3] — 2026-12-23

The third beta of 0.9.3: Reports, built on a daily history of each device's status, a dashboard that shows the last 30 days, a clearer Network Map with View settings, and slimmer pages that leave more room for the content.

### Added
- **Reports.** A new Reports page with four reports over a week, a month, 90 days or a year, by site, group or vendor: a **network summary**, **availability** (by site, type and device), **inventory and firmware** (which models run mixed versions), and **config protection** (devices without a recent backup, and what changed). Every table downloads as CSV. Every role can read them; they hold no config text and no client identities.
- **Print a report or save it as PDF.** A **Print or save as PDF** button (or Ctrl+P) on every report prints a clean page on Letter or A4: a title with the dates and filters, all rows with the headings repeated on each page, and light colors whatever theme you use.
- **Each month is kept.** When a month ends, NetHelper saves the network summary of the whole network and keeps the last 13. Pick a saved month as the period to see it as it was then; the summary also lists the saved months side by side, so alerts and config changes can be compared after the originals have been deleted.
- **Daily status history.** NetHelper now records how long each device spends online, in warning, offline and in maintenance each day, using the same status the Devices page shows. Availability is time online divided by time online plus offline; warning and unmeasured time are shown beside it. At the upgrade, up to a month before it is filled in from the status changes NetHelper had already logged; those days are marked as estimated, because time NetHelper was stopped isn't always known for them. History is kept 400 days (`STATUS_HISTORY_RETENTION_DAYS`); `STATUS_HISTORY_ENABLED=false` turns the recording off.
- **Devices offline the whole time are listed apart.** Spares and retired gear that were not online at all in a report's period (and offline for at least 3 days of it) get their own **Offline throughout** table with when they were last seen, and are left out of the availability, outage, site and daily figures. The report always says how many were left out.
- **Dashboard: the last 30 days.** Availability, backups up to date and models with mixed firmware, each opening its report.
- **View settings on the Network Map.** A **View** button sets how much the map shows: Simple, Standard or Detailed, or pick yourself: how much each device card says, port names on links, devices with no links, watched devices, network gear and phones or computers not in the inventory, the minimap, and fading devices that are online so the rest stand out. The button counts what is hidden, and your choice is kept in the browser. "Discovered hosts", "VLAN mismatches" and "Auto-arrange" moved into this menu.
- **A time zone for reports** (Settings → Data collection), in which report days and months begin and end.

### Changed
- **Slimmer page headings.** The title row on every page is about a third shorter with a smaller description, so more of the page fits on the screen, and the Network Map has the same margins as the other pages.
- **More room for the list on the Devices page.** The status cards are now one slim row beside the Network/Watched switch, and still filter the list with a click. The table's toolbar stays on one row at every window size: its buttons become icons, then its title makes way for the search. Only filters in use take a second row.
- **Dashboard tiles** are much shorter, in the same order as on the Devices page (Online, Offline, Warning, Total) and with the same icons. The warning tile had no icon at all.
- **Dashboard: device status over time.** The doughnut is now a stacked chart of the last 30 days, showing the share of time devices spent online, in warning and offline each day, ending in a wide **Now** bar with the current percentages and counts. Click a status to list its devices.
- **Device status is easier to see on the Network Map.** Each card has a colored stripe and a status icon, and a device that is offline, in warning or in maintenance is tinted; any status but online is also spelled out. The minimap uses the same colors, a VLAN or VXLAN overlay no longer fades the status away, and the device panel lists it.
- **The Network Map's toolbar stays on one row**, leaving more room for the map: its fields shrink and its buttons become icons in a smaller window, and it folds away in a very narrow one. **Save layout** appears once something was moved, and a chip beside the page title counts VLAN mismatches and marks them.
- **The Network Map's VLAN, VXLAN and Layers key can be minimized** at any screen size, and stays as you left it.
- **Availability by month on the device page** now shows the same availability as the reports, with outages and the time in each status. The ping figure is still there as **Ping replies**: it counts pings only, so a device its cloud reports online could look down.

### Fixed
- **Dashboard card trends** said "from last hour" or "from last sync" but compared with the page's previous refresh, and some showed a count as a percentage. They now show the change in the count since the last refresh.

### Upgrading
- Three database migrations (daily device status and the report time zone; saved monthly summaries; estimated days), applied automatically when the backend starts.

## [0.9.3-beta.2] — 2026-12-22

The second beta of 0.9.3: Discovery says where each MAC came from or why there is none, devices nothing has observed read Unknown instead of offline, and a schedule that can't run no longer stops the backend from starting. Some settings are now checked at startup: read Upgrading below first.

### Added
- **Discovery says where each MAC came from.** In a scan's results, the MAC column shows its source (the sweep, the NetHelper server's ARP table, Port Identity, or a cloud), and for a host without a MAC an explanation of why: on a routed subnet no switch NetHelper reads knows it, Port Identity is turned off, switches see several MACs on that address, or NetHelper runs in Docker's bridge network. Scans taken before this version show neither.
- **Automation schedules on System Status.** Each scheduled automation now appears under Scheduled work, and like config backup schedules it raises **Scheduled work stopped** when its schedule stops firing.

### Changed
- **A host matched in a cloud by IP gets its MAC.** On a routed subnet, Discovery used to take only the vendor, type, name and serial from the matching cloud device; it now takes its MAC too, so the host also matches an inventory device by MAC.
- **Scheduled work stopped now covers cron schedules.** Config backup and automation schedules raise that alert once three of their own firings have passed without a finished run (a weekday-only schedule isn't late over the weekend). Until now they never raised it.

### Fixed
- **Renaming a service check could clear an active alert.** Renaming a check or saving it with an unchanged masked credential now preserves its last result, failure count and open alerts.
- **Merging devices left references to the merged-away rows.** A Port Identity client that had moved to a merged switch, a Manual or Schedule trigger's device list, and a saved Network Map position now follow the kept device.
- **A direct device NetHelper has never observed no longer reads offline.** With ping turned off, or before its first ping, its status is now **Unknown** everywhere: the Devices page (chip, filter, counts, default order), automation conditions, Prometheus, the inventory list, the MCP tools and System Status's device counts. In Nagios, `/metrics/check` returns UNKNOWN for it unless an open alert says more.
- **A schedule the job scheduler can't run could keep NetHelper from starting.** Backup and automation schedules written as `H 2 * * *`, `@weekdays`, `@weekends` or `@minutely` were accepted but could never run, and a config backup schedule saved that way stopped the backend at its next start. They are now refused when saved, and a stored one is skipped at startup with a log line naming the schedule or automation. Oversized expressions are refused too (the `cron-parser` memory exhaustion advisory).
- **The Network Map ignored service checks.** A watched device whose status is decided by a check showed its ping status on the map; it now shows the check's, in 2D and 3D. When such a check changes, an open page (the map, the Devices data) also updates at once instead of after a reload.

### Security
- Updated `ws` (two denial-of-service fixes, GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525) and `nodemailer` (email address parsing).

### Upgrading
- **Offline counts may drop**: direct devices with ping turned off move from offline to unknown. `nethelper_device_status` has a new `status="unknown"` series and `/metrics/inventory` can return `unknown`. An automation that relied on `status = offline` to match such devices no longer does; `status != online` still matches them.
- One database migration (where each discovered MAC came from), applied automatically when the backend starts.
- **Settings that were never checked are now checked at startup**: the ping monitor (`PING_MONITOR_*`), `SSH_PORT`, `NETCONF_PORT`, `SSH_CONNECT_TIMEOUT`, `SSH_COMMAND_TIMEOUT`, `DISCOVERY_SCAN_TIMEOUT`, `BACKUP_GIT_TIMEOUT_MS`, `SERVICE_LOG_LEVELS`, `DEBUG_SERVICES` and the legacy `ARUBA_CENTRAL_*`. A value the backend can't use used to fall back to the default without a word; now the backend refuses to start and names the variable. For example `PING_MONITOR_TIMEOUT` is in seconds (1–30), so `2000` is refused. Defaults are unchanged.

## [0.9.3-beta.1] — 2026-12-21

The first beta of 0.9.3: metrics for Prometheus, Zabbix and Nagios-style tools, hourly response time and availability history, System Status trends, and service checks that test whether a service answers (web pages, certificates, DNS, NTP, RADIUS and more), with history and sign-in. Installs on 0.9.2 are not told about it (the update notice offers betas only to installs already running one).

### Added
- **Metrics for Prometheus, Zabbix and other monitoring tools.** NetHelper now publishes what it knows at `/metrics`, in the Prometheus text format: each device's status, ping, cloud status, last config backup and last config change, open alerts and wired clients, alerts by rule, and cloud integration syncs. Admin tokens also get NetHelper's own health: scheduled jobs, ping sweeps, queues, application backups. Your monitoring tool keeps the history and the alert rules. It reads with an API token that has the new **Metrics** class (**Settings → MCP Access**), which any role can give its own token, limited to device groups if you like. The token dialog shows ready-made Prometheus, Zabbix and curl setups. Guide: [`docs/METRICS.md`](docs/METRICS.md).
- **Response time and availability history.** NetHelper now keeps each device's ping results per hour for 90 days (`PING_HISTORY_RETENTION_DAYS`): the History tab has a Response time lane (min to max, average, lost pings) and the device Overview an "Availability by month" card, for network gear and watched devices alike. One row per device per hour; nothing per port. Zoomed out past a week, the lane draws wider columns (3 hours at 30 days, 12 at 90) showing the range of hourly averages, and a column with an hour of no reply at all stays red.
- **Metrics export is opt-in.** An admin turns it on under the new **Settings → Monitoring** tab; until then the metrics endpoints answer "not found" and no token can be given the Metrics class.
- **Zabbix discovery and Nagios checks.** `/metrics/inventory` lists your devices as JSON (name, IP, vendor, platform, model, groups, site) for Zabbix low-level discovery or any other inventory. `/metrics/check` gives NetHelper's verdict on the fleet or one device as a Nagios plugin result, and the new `deploy/monitoring/check_nethelper` plugin turns it into the exit code Nagios, Icinga and Naemon read. Thresholds stay NetHelper's alert rules.
- **Checks: is the service answering, not only the address?** A new **Checks** page tests destinations from the NetHelper server, each on its own interval: a TCP port, a web page (status, a word it must contain, a slow threshold), a TLS certificate (expiry, trust, name), a DNS server (a name and record type, optionally the expected answer), a service greeting (SMTP, SSH, FTP, IMAP) or an NTP server (answers, synchronized, offset). A check belongs to a watched device, where it follows the device's address and shows on its Overview, or stands alone (an external portal, a public resolver); network gear can't have checks for now. It goes down after the number of failures in a row you choose, can alert (**Service check failing**, **Certificate expiring**), and its status changes appear in **Activity** (category Checks, off by default) and the MCP tool `list_checks`. No stored credentials; loopback and link-local targets are refused.
- **A check can decide a watched device's status.** For a device that doesn't answer ping (a camera, or a firewall that drops ICMP), tick **Use for the device's status** on one of its checks: the check alone then makes the device online, warning (degraded) or offline, and ping is shown as context only. The device's offline alert, its availability and the History tab (a lane for the check and a Status lane) follow the check. One check per device; a check that is turned off or removed hands the status back to ping.
- **Checks, round 2.** Each check now keeps its results per hour (for `CHECK_EVENT_RETENTION_DAYS`): its details on the Checks page show a latency chart and availability over 24 hours, 7 or 30 days, and the device's History tab has a lane per check with its latency. Select checks on the Checks page to run, pause, resume, turn alerts on or off, or delete them together. **Add check** appears on Discovery hosts, Port Identity clients, **Where is…** results and at the end of **Watch a device**, with the type guessed from the open ports (443: the web page and its certificate; 22: the SSH greeting). `/metrics` gets a `checks` section (up, degraded, latency, days until a certificate expires).
- **Checks that sign in.** A web page check can sign in (user name and password, a bearer token, or a custom header such as an API key) to check the page behind a login or a status API that wants a token. A new **RADIUS server** check sends a signed Status-Server request with the shared secret, proving the server answers the way Wi-Fi and VPN sign-ins need. Secrets are stored encrypted, never shown again, and must be typed again when the check is pointed somewhere else; `npm run key:rotate` covers them.
- **System Status trends over days.** The Cloud integrations and Scheduled work cards each get a chart button: a cloud integration's API calls per hour (succeeded, rate-limited, failed) and a job's run time against its interval (failures, runs over the interval, skipped runs) over 24 hours, 7, 30 or 90 days. NetHelper keeps these as hourly totals for 90 days (`SYSTEM_HISTORY_RETENTION_DAYS`); the cards themselves still show the last hour from memory.
- **"Open in" links on device pages.** Under **Settings → Monitoring**, admins can add up to five link templates (`{{name}}`, `{{ip}}`, `{{serial}}`, …) that open the same device in Zabbix, Grafana or anywhere else.

### Upgrading
- Five database migrations (the monitoring settings, hourly ping history, service checks, hourly System Status totals, hourly check results), applied automatically when the backend starts.
- **Bare metal**: to use the metrics endpoints, copy the `/metrics` location block from `deploy/nginx/nethelper.conf` into your nginx site and reload nginx. Docker Compose needs nothing.
- New optional settings, all with defaults (see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)): `METRICS_ENABLED`, `METRICS_RATE_LIMIT_MAX`, `METRICS_CHECK_RATE_LIMIT_MAX`, `METRICS_CACHE_SECONDS`, `PING_HISTORY_RETENTION_DAYS`, `SYSTEM_HISTORY_RETENTION_DAYS`, `CHECKS_ENABLED`, `CHECK_SWEEP_INTERVAL`, `CHECK_CONCURRENCY`, `CHECK_EVENT_RETENTION_DAYS`.

## [0.9.2] — 2026-12-20

Everything from `0.9.2-beta.1` and `0.9.2-beta.2`, and what came after them, summed up for an install coming from 0.9.1; the beta sections in [`CHANGELOG.md`](https://github.com/bryanbuck/nethelper/blob/master/CHANGELOG.md) keep the detail. It is still pre-1.0, so behavior may change between minor versions; automations remain experimental, and Cisco Meraki and the MCP server are previews. What has been tested on real equipment: [`docs/SUPPORT.md`](docs/SUPPORT.md).

### Added
- **Spanning tree on every switch platform.** 0.9.1 showed it on AOS-CX only; the Ports tab now also marks the ports spanning tree blocks on AOS-S and Cisco IOS (SSH) and Junos (NETCONF, or SSH when NETCONF is off), and reads it from Juniper Mist and Aruba Central (AOS-CX switches) for a switch its cloud manages. A port a guard holds shows **Blocked by STP** with the reason (Root Guard, Loop Guard, BPDU Guard, PVID mismatch; on Cisco IOS also a port BPDU Guard has err-disabled), a redundant link held in reserve **STP backup path**. On AOS-CX the Live tab follows spanning-tree changes as the switch pushes them. Checked on a lab switch of each platform with a loop cable and then a guard holding a port. Cisco Meraki is not read yet.
- **Alert: Port held by spanning tree** (warning). Opens when a guard holds a switch port and resolves when it lets go, one alert per port, from each Port Identity collection (every 30 minutes by default). A backup port never alerts, and a port the cloud already raised a spanning-tree alarm for is left to that alarm. Turning Port Identity collection off, or deleting its data, resolves the open ones.
- **Network Map: where each VLAN reaches hosts.** The VLAN overlay used to stop at the switches. It now also shows what each VLAN reaches past them, from data NetHelper already collects: a switch's access ports in the VLAN and the wired clients Port Identity saw on it, leaving out ports that lead to other network gear. A trunk to a host (a hypervisor, a NAS, a phone with a PC behind it) counts too. On the map, a switch reads "6 ports · 11 clients", or gets a dashed border when it only passes the VLAN through. The device panel's **At the edge** lists them per VLAN and links to the switch's Ports tab, filtered to that VLAN. Wireless clients are not counted yet.
- **VLANs for access points and hosts, from their switch port.** An access point, a watched device or a phone or host neighbor that reports no VLANs of its own now shows the VLANs of the switch port it is on, marked as inferred, with its management VLAN (the one the switch learned its MAC on, else the one whose subnet holds its IP). Its links are then judged like any other in the VLAN overlay.
- **Network Map in 3D, and Trace path.** A 2D/3D switch on the map. The floor is the same layout as 2D; VLANs stack above it as tiers (several at once) under the VXLAN plane, where tunnels arc between VTEPs. **Trace path** steps hop by hop over collected links, within one VLAN or through a VXLAN tunnel, and goes around the links spanning tree blocks (and links to a switch's out-of-band management port), so within a VLAN it follows the path the switches forward on (as of the last Port Identity read). It names what it went around and any switch on the way whose spanning tree wasn't read; routing between VLANs and ECMP are not modelled. Either end can be a host: type a name, IP or MAC to find a wired client or watched device. Between VLANs it goes through a device that routes both (taken as the gateway); where two different devices route them, it shows both and says the routing between them isn't read. Links spanning tree blocks are drawn dashed, in 2D and 3D, and a link's details say which end is blocked and why. The 3D view needs WebGL and is downloaded only when opened.
- **Alert: Expected device missing from its port** (warning). A port note can pin the device that belongs on the port (Ports tab, **Expected device**); an alert opens when it isn't there after a Port Identity read, saying whether it moved (and where to), other devices are on the port instead, or the port is empty (and whether its link is down). A device that is only quiet still counts as there. It resolves when the device is back, or at once when you remove or change the pin. A watched device's Overview can set the pin for the port it is on (**Alert when it leaves its port**).
- **Config backup over SSH for a cloud-managed switch** (opt-in per switch). An AOS-S under Aruba Central couldn't be backed up. **Edit device** now has **Back up its config over SSH** for a cloud-managed AOS-S, Junos or IOS switch: backups read `show running-config` with the switch's device credential (AOS-S needs a manager login), with versions, diffs and the Git mirror as for any switch. It is off by default, read-only, and covers backups only. When the read fails, the cloud is tried next; if the cloud can't back it up either, the backup shows why the SSH read failed.
- **Connect an AI assistant (MCP, preview).** NetHelper runs an MCP server at `/mcp`, so Claude Code, Claude Desktop or another MCP client can answer questions from what NetHelper has collected, across every vendor and cloud: fleet status, alerts, a device's history, the Activity feed, LLDP/CDP neighbors, switch ports, what is plugged in where, who has an address, the blast radius of a device or uplink, and (when an admin allows it) config changes with every secret replaced by a fingerprint. It only reads. The assistant signs in with a personal **API token** (Settings → **MCP Access**, every role): shown once, at most your own role, limited to the kinds of data you tick and optionally to some device groups, expiring within a year; the token dialog shows the setup for Claude Code and Claude Desktop. Changing your password, or an admin resetting it, revokes your tokens. Every tool call is in the audit log, kept for `AUDIT_TOOL_CALL_RETENTION_DAYS` (90). What a tool returns goes to your assistant's model provider. `MCP_ENABLED=false` turns it off. So far checked with Claude Code. See [`docs/MCP.md`](docs/MCP.md).
- **More Devices filters, and several values per filter.** New filters: **Vendor**, which together with Device Type finds one vendor's access points; **Cloud** (managed directly, any cloud, or one integration by name); **Connection** (connected, failed, never tested, no credential); and **Monitoring** (ping turned off, always live-monitored). **Platform** groups its choices by vendor and adds **Not set**, which covers cloud-managed APs and switches never classified. Every filter except Location can hold several values, any of which matches (e.g. Offline or Warning). Links carry them comma-separated (`?status=offline,warning`), and filters saved before this release still work. Location suggests every location set on a device, not only those on the current page.
- **History tab: zoom and scroll, down to 4 hours.** A **4 h** preset joins 24 h, 7 days and 30 days, and the timeline zooms (Ctrl + scroll, a trackpad or touch pinch, the zoom buttons, or + and −) from 4 hours to 90 days wide, and scrolls back in time (drag it, scroll sideways or Shift + scroll, the arrows, or the arrow keys). The totals and the Config changes list count only the time shown. **Now** returns to the present.
- **Watched devices: bulk category and a remembered list.** The Watched list's bulk actions gain **Category**. The list keeps its status, category, search, sort and page size in the URL and remembers them per user in this browser, as the Network table does. **Activity** can be narrowed to one category of watched device (printers, cameras…).

### Changed
- **Discovery's auto-detect** no longer offers container and VM bridges (Docker's networks, `docker0`, `virbr`…) or link-local addresses; VLAN subinterfaces are still offered. In Docker Compose's default bridge network, where NetHelper can't see the server's own subnets, it suggests nothing: a scan, or an automation's **Run Discovery** step, must list its subnets (see Upgrading below). An invalid subnet is refused with a message. [`docs/INSTALL.md`](docs/INSTALL.md) "Network access and discovery" explains where discovery gets MAC addresses and how to reach other VLANs.
- **Settings**: the config-backup Git mirror has its own **Git Mirror** tab (admins), so API Credentials holds only cloud integrations and device credentials; API tokens are under **MCP Access**.
- A failed spanning-tree read keeps the state last read instead of clearing it, on the Ports and Live tabs alike.
- The MAC vendor table is refreshed from the IEEE registry.

### Fixed
- The Devices list left out devices with ping turned off from its default order while the status summary counted them ("9 online devices" over 5 rows).
- **Export CSV → All** on the Devices page exported watched devices along with the network gear the table lists. It now exports the same devices the table shows.
- Ports are listed in the order they sit on the switch, also on Junos switches with more than one port type: an EX4000-12MP's `mge-0/0/0`–`3` now come before `ge-0/0/4`–`11`. This applies to the Ports tab, the Neighbors tab and the Network Map's link list. Cisco names stay grouped by type, because `Gi0/1` and `Te0/1` are two different ports. LAGs come after the physical ports, then logical interfaces.
- AOS-S config backups over SSH no longer split long lines: the switch wraps its config at the terminal width, and NetHelper's 80-column session cut lines like `password … sha1` and a prefix-list's `le 24` in two. Backups now use a wide terminal and leave out the `Running configuration:` line.
- Aruba CX switches without PoE, or with spanning tree off, no longer log an error on every Port Identity read and every few seconds on the Live tab.

### Upgrading from 0.9.1
- Take a backup first (Settings → App Backup → Run now), then `./install.sh --upgrade` (Docker Compose) or `nethelper-admin upgrade` (bare metal). See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading).
- Three database migrations (API tokens, a spanning-tree read time per port source, the per-switch SSH config backup setting), applied automatically when the backend starts; all add tables or columns.
- **Docker Compose**: the stack now runs with `HOST_NETWORK=false` (the host-network override sets `true`), so Discovery suggests no subnets and an automation's **Run Discovery** step without subnets fails until you list them. Before, it scanned the container's own Docker network.
- **Bare metal**: the upgrade doesn't change your nginx site. To use the MCP server, copy the `location = /mcp` block from `deploy/nginx/nethelper.conf` into it and reload nginx.
- New optional settings, all with defaults (see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)): `MCP_ENABLED`, `MCP_RATE_LIMIT_MAX`, `AUDIT_TOOL_CALL_RETENTION_DAYS`, `HOST_NETWORK`.
- The first AOS-S backup over SSH after upgrading shows the formerly split lines as changed.

### Upgrading from 0.9.2-beta.2
- No database migrations. The same commands with `--version 0.9.2`, or without it (a beta install moves to the newest release). Of the changes above, the Devices filters, History zoom, watched-device additions, Discovery's auto-detect and the fixes are new since beta.2; mind the Docker Compose note on Run Discovery steps.

## [0.9.2-beta.2] — 2026-12-13

The second beta of 0.9.2: the Network Map shows where each VLAN reaches hosts and gains a 3D view, Trace path runs from host to host around links spanning tree blocks, a port can alert when its expected device is missing, and an AOS-S under Aruba Central can be backed up over SSH. Installs on 0.9.1 are not told about it (the update notice offers betas only to installs already running one).

### Added
- **Network Map: where each VLAN reaches hosts.** The VLAN overlay used to stop at the switches. It now also shows what each VLAN reaches past them, from data NetHelper already collects: a switch's access ports in the VLAN and the wired clients Port Identity saw on it, leaving out ports that lead to other network gear. A trunk to a host (a hypervisor, a NAS, a phone with a PC behind it) counts too. On the map, a switch reads "6 ports · 11 clients", or gets a dashed border when it only passes the VLAN through. The device panel's **At the edge** lists them per VLAN and links to the switch's Ports tab, filtered to that VLAN. Wireless clients are not counted yet.
- **VLANs for access points and hosts, from their switch port.** An access point, a watched device or a phone or host neighbor that reports no VLANs of its own now shows the VLANs of the switch port it is on, marked as inferred, with its management VLAN (the one the switch learned its MAC on, else the one whose subnet holds its IP). Its links are then judged like any other in the VLAN overlay.
- **Network Map in 3D.** A 2D/3D switch on the map. The floor is the same layout as 2D; VLANs stack above it as tiers (several at once) under the VXLAN plane, where tunnels arc between VTEPs, so VLANs and VXLAN show together. **Trace path** steps hop by hop over collected links, within one VLAN or through a VXLAN tunnel, and goes around the links spanning tree blocks (and links to a switch's out-of-band management port, which carry none of its traffic), so within a VLAN it follows the path the switches forward on (as of the last Port Identity read). It names what it went around and any switch on the way whose spanning tree wasn't read; routing between VLANs and ECMP are not modelled. Links spanning tree blocks are drawn dashed on the map, in 2D and 3D (in 3D with a ring at the blocked end), and a link's details say which end is blocked and why. Either end of a trace can also be a host: type a name, IP or MAC to find a wired client or watched device, and the path starts at its switch port in its VLAN. Between VLANs it goes through a device that routes both (taken as the gateway); where two different devices route them, it shows both and says the routing between them isn't read. The 3D code is downloaded only when you open the 3D view. It needs WebGL; without it the map offers to go back to 2D.
- **Alert: Expected device missing from its port** (warning). A port note can pin the device that belongs on the port (Ports tab, **Expected device**); now an alert opens when it isn't there after a Port Identity read, saying whether it moved (and where to), other devices are on the port instead, or the port is empty (and whether its link is down). A device that is only quiet still counts as there. It resolves when the device is back, or at once when you remove or change the pin.
- **Config backup over SSH for a cloud-managed switch** (opt-in per switch). An AOS-S under Aruba Central couldn't be backed up: Central's config endpoint isn't verified on New Central, and NetHelper never signed in to a cloud-managed switch for its config. **Edit device** now has **Back up its config over SSH** for a cloud-managed AOS-S, Junos or IOS switch: backups read `show running-config` with the switch's device credential (AOS-S needs a manager login), with versions, diffs and the Git mirror as for any switch. It is off by default, read-only, and covers backups only. When the read fails, the cloud is tried next; if the cloud can't back it up either, the backup shows why the SSH read failed.

### Changed
- **Settings: Git Mirror and MCP Access tabs.** The config-backup Git mirror moved out of API Credentials into its own **Git Mirror** tab (admins), so API Credentials holds only cloud integrations and device credentials. **API tokens** is now **MCP Access**, set apart from the AI settings; old links to `?tab=api-tokens` still land there.
- MCP tool-call audit rows are deleted after `AUDIT_TOOL_CALL_RETENTION_DAYS` (default 90) by the daily cleanup; until now nothing removed them, so the table and every application backup grew with MCP use. Rows for creating and revoking tokens are kept.
- Changing your own password now also revokes your MCP API tokens, as an admin reset already did: a password change is often a suspected compromise, and a token made with the old password would have kept working.

### Fixed
- AOS-S config backups over SSH no longer split long lines: the switch wraps its config at the terminal width, and NetHelper's 80-column session cut lines like `password … sha1` and a prefix-list's `le 24` in two. Backups now use a wide terminal and leave out the `Running configuration:` line, so the first AOS-S backup after upgrading shows those lines as changed. The MCP config scrubber joins the split lines of older backups before scrubbing, so a password hash on its own line is no longer missed.
- Turning Port Identity collection off, or deleting its collected data, now resolves the open **Port held by spanning tree** alerts, which no later read would have cleared.
- **MCP:** `where_is` named watched devices outside a token's device scope; they are now masked, as `port_details` already did. Alert text from `list_alerts` and `activity` no longer names clients (MACs, hostnames) for a token without the identity data class, or a switch outside the token's scope.
- A switch read by more than one source (for example once through its cloud, then directly) could keep showing a port as held by spanning tree after a newer read found it free, on the Ports tab and now on the map. The newest spanning-tree read decides.
- Spanning-tree state that Aruba Central reported for a switch was reused indefinitely once the Network Map stopped reading that switch through Central; an answer older than two map intervals now counts as not read.
- Aruba CX switches without PoE, or with spanning tree off, no longer log an error on every Port Identity read and every few seconds on the Live tab: the switch answering "not found" there is expected.

### Upgrading from 0.9.2-beta.1
- Two database migrations (a spanning-tree read time per port source, and the per-switch SSH config backup setting), applied automatically when the backend starts. Take a backup first (Settings → App Backup → Run now), then `./install.sh --upgrade --version 0.9.2-beta.2` (Docker Compose) or `nethelper-admin upgrade --version 0.9.2-beta.2` (bare metal). See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading). From 0.9.1, read the 0.9.2-beta.1 notes below too.
- AOS-S backups taken over SSH before this release may show one changed backup: long lines are no longer split.

## [0.9.2-beta.1] — 2026-12-10

The first beta of 0.9.2, for early testing: spanning-tree state on every switch platform, with an alert for a port a guard holds, and a preview of the MCP server that lets an AI assistant read NetHelper. Installs on 0.9.1 are not told about it (the update notice offers betas only to installs already running one).

### Added
- **Spanning tree on every switch platform.** 0.9.1 showed it on AOS-CX only; the Ports tab now also marks the ports spanning tree blocks on AOS-S and Cisco IOS (SSH) and Junos (NETCONF, or SSH when NETCONF is off), and reads it from Juniper Mist and Aruba Central (AOS-CX switches) for a switch its cloud manages. A port a guard holds shows **Blocked by STP** with the reason (Root Guard, Loop Guard, BPDU Guard, PVID mismatch; on Cisco IOS also a port BPDU Guard has err-disabled), a redundant link held in reserve **STP backup path**. On AOS-CX the Live tab follows spanning-tree changes as the switch pushes them. Checked on a lab switch of each platform with a loop cable and then a guard holding a port. Cisco Meraki is not read yet.
- **Alert: Port held by spanning tree** (warning). Opens when a guard holds a switch port and resolves when it lets go, one alert per port, from each Port Identity collection (every 30 minutes by default). A backup port never alerts, and a port the cloud already raised a spanning-tree alarm for is left to that alarm. Checked opening on three switches at once and resolving once the loops were removed.
- **Connect an AI assistant (MCP, preview).** NetHelper runs an MCP server at `/mcp`, so Claude Code, Claude Desktop or another MCP client can answer questions from what NetHelper has collected, across every vendor and cloud: fleet status, alerts, a device's history, the Activity feed, LLDP/CDP neighbors, switch ports, what is plugged in where, who has an address, the blast radius of a device or uplink, and (when an admin allows it) config changes with every secret replaced by a fingerprint. It only reads. The assistant signs in with a personal **API token** (Settings → **API tokens**, every role): shown once, at most your own role, limited to the kinds of data you tick and optionally to some device groups, expiring within a year; the token dialog shows the setup for Claude Code and Claude Desktop. Every tool call is in the audit log. What a tool returns goes to your assistant's model provider. `MCP_ENABLED=false` turns it off. So far checked with Claude Code. See [`docs/MCP.md`](docs/MCP.md).

### Changed
- A failed spanning-tree read keeps the state last read instead of clearing it, on the Ports and Live tabs alike.

### Upgrading from 0.9.1
- One database migration (API tokens), applied automatically when the backend starts. Take a backup first (Settings → App Backup → Run now). A 0.9.1 install moves to a beta only when you name it: `./install.sh --upgrade --version 0.9.2-beta.1` (Docker Compose) or `nethelper-admin upgrade --version 0.9.2-beta.1` (bare metal). See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading).
- **Bare metal**: the upgrade doesn't change your nginx site. To use the MCP server, copy the `location = /mcp` block from `deploy/nginx/nethelper.conf` into it and reload nginx. Docker Compose needs nothing.

## [0.9.1] — 2026-12-09

Everything from `0.9.1-beta.1` to `0.9.1-beta.5`, summed up for an install coming from 0.9.0; the beta sections in [`CHANGELOG.md`](https://github.com/bryanbuck/nethelper/blob/master/CHANGELOG.md) keep the detail. It is still pre-1.0, so behavior may change between minor versions; automations remain experimental and Cisco Meraki is a preview. What has been tested on real equipment: [`docs/SUPPORT.md`](docs/SUPPORT.md).

### Added
- **Port Identity: what is plugged into each switch port.** Switch pages get a **Ports** tab listing each port's connected devices (vendor from the bundled IEEE MAC registry, IP, hostname, the cloud's classification, 802.1X user, PoE draw or fault) and how fresh each sighting is. Read from the switch's own MAC and ARP tables on AOS-CX (REST), Junos (NETCONF, or SSH when NETCONF is off), AOS-S and Cisco IOS (SSH), and from the client lists of Aruba Central, Juniper Mist and Cisco Meraki; DHCP snooping bindings fill in addresses where the router isn't managed. Operators label ports (location, owner, notes, with history); labels also show on the Live and Neighbors tabs. **Where is…** on the Devices page finds a MAC, IP or hostname across every switch. Settings → **Data collection** (admins) turns collection on or off and sets how often it runs. A switch its cloud manages is read through the cloud; its own tables can also be read over SSH, per switch (**Also read its own tables over SSH** on its Ports tab, off by default). Read-only: nothing is written to switches or clouds.
- **Watched devices.** Printers, cameras, IoT devices, servers and other non-network gear can be watched: ping only, no credential. Each gets a status, a History tab and availability over 24 hours, 7 days and 30 days. Watch from a Discovery scan, a switch's Ports tab, **Where is…** or by hand. A watched device with a known MAC shows the switch port it is on (and what it announces over LLDP/CDP), follows its MAC to a new IP address, and records port moves. Offline alerts are opt-in per device, with their own delay. The Devices page has a **Network / Watched** switch; fleet counts, backups, the Network Map and credentials keep meaning network gear.
- **Cisco IOS and IOS-XE switches, managed directly over SSH**: connection test, config backups with diffs and schedules, firmware/model/serial from `show version`, CDP/LLDP neighbors and VLANs on the Network Map (including the VLAN overlay), and Port Identity. A device credential can carry an **Enable Secret** for a login that lands at `>`. Checked on a Catalyst 3560E (IOS 15.0(1)SE2), including `enable`, a Cisco IP phone and PoE; IOS-XE has not met hardware yet. See [`docs/hardware/IOS_NOTES.md`](docs/hardware/IOS_NOTES.md).
- **Cisco Meraki (preview).** Add a Meraki organization under Settings → API Credentials → Cloud Integrations with a read-only API key: device sync and status, JSON snapshots of device, organization, network and template settings (Meraki has no running-config; secrets are replaced by fingerprints), LLDP/CDP links on the Network Map, Meraki alerts in Activity, and switch clients on the Ports tab. It only reads. Checked on one live organization; appliances, stacks and templates haven't been seen yet. Details: [`docs/MERAKI.md`](docs/MERAKI.md).
- **Ports blocked by spanning tree are visible** on AOS-CX switches: the Ports and Live tabs mark a port STP holds while it is up ("Blocked by STP: Root Guard", Loop Guard, BPDU Guard, PVID mismatch) and a redundant link held in reserve ("STP backup path"). An active cloud alarm that names a port also shows on that port.
- **Email set up in the app**: Settings → Notifications → **Email server** (admins), with Gmail and Microsoft 365 presets, **Check sign-in** and **Send test** before saving, and failures explained in terms of what to change. The password is stored encrypted. `SMTP_HOST` in the environment still works and shows read-only.
- **Turn ping off for a device or a whole site**: **Ping this device** on the edit form, or **Ping → Stop pinging** for a selection. Its status then comes from its cloud alone and its ping alert closes. Watched devices are always pinged.
- **NetHelper watches itself.** Alerts about the application: **Scheduled work running long**, **Scheduled work stopped**, **Low disk space**, **NetHelper responding slowly**, **Database near connection limit**, **Live monitoring at its limit**, **Ping sweeps running long** and **Ping monitor near capacity**. Their notifications are sent straight from the backend, so they arrive while Redis is down. See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#nethelpers-own-alerts).
- **System Status** (admins) gains a panel per cloud integration (health, API calls in the last hour, the quota the cloud reports, last sync and status refresh), a Ping monitor card (sweep time against the interval, headroom, trend), a Scheduled work card (each recurring job's last run, overruns, skips) and slow database queries. Application backups and the Git mirror are on the Storage list.
- **Update notice.** Admins see when a newer release is out, next to the version in the status bar and on System Status, from one anonymous daily read of this project's GitHub release list (`UPDATE_CHECK_ENABLED=false` turns it off). NetHelper never updates itself: on the server, `./install.sh --upgrade` (Docker Compose) or `nethelper-admin upgrade` (bare metal) downloads and checks the release, takes an application backup, swaps the trees and restarts. These commands take over from 0.9.1 on; this upgrade is still by hand (below).
- **Application backups**: off-host copies over SFTP (password or key login, host key pinned on first use, retention applied there too; encrypted archives only) with an **Application backup not copied off-host** alert, an **Application backup overdue** alert for a schedule that stopped succeeding, and `npm run app:backup` on the command line.
- **Devices list puts what needs attention first** (unacknowledged offline, warnings, acknowledged offline, then the rest), and an acknowledged outage shows as a grey **Acknowledged**.
- **Last sync on each cloud integration's card** under Settings (when, how many devices, or why it failed and when it last worked).
- **Add credential** is the first entry of every device credential picker (Add Device, Edit Device, the bulk Credential action), and the new credential is selected for you.
- **Vendor names for any MAC address**, from a bundled copy of the IEEE registry, on the Ports tab, in Discovery and in the address lookup.
- **More automation steps** (automations remain experimental): **Notification Channel**, **Email**, **HTTP Request** (header values stored encrypted; addresses on the NetHelper host itself refused), **Run Discovery** and a **Time Window** condition. None of them writes to a device.
- **Daily cleanup**: a backup, automation run or discovery scan cut off by a restart is marked failed after a day; failed backup entries and old discovery scans are deleted after 90 days.

### Changed
- **Adaptive ping monitor.** Devices that answered last time are pinged first, and a sweep that can't finish in time takes fewer attempts, a shorter timeout, then more pings at once, so about 2,400 devices can go silent together before sweeps run late (150 did before). A device is still marked offline only after three missed sweeps. `PING_MONITOR_TIMEOUT` now defaults to 2 s (was 5); `PING_MONITOR_ADAPTIVE=false` keeps fixed rules.
- **Discovery** says what a host is to your inventory (**In inventory**, with a link) instead of "Conflict", and warns only on a real disagreement. Cisco and Juniper hosts get vendor and platform on import, so backups and tests work without editing the device first.
- **Notification bursts become digests**: a channel sends its first five notifications in a minute one by one, then one digest a minute (webhook `event: alert.digest`).
- **Faster and calmer at scale**: stored credentials are decrypted once instead of on every read (about half a second each before); new database indexes for History, availability, Run History, backups and Activity (built when the backend first starts after the upgrade, a few seconds per million stored device events); batched status updates and alert counts when many devices change at once; at most two short-lived sessions per device across NetHelper's own jobs (`DEVICE_SESSION_LIMIT`); a scheduled job never runs beside its own previous run.
- **Cloud requests**: Central and Mist requests time out after 30 seconds, a rate-limited request is retried once after the wait the cloud asks for, jobs that need a new Central token at the same moment share one request, and a refused token request reports the rate limit instead of "Unable to connect". Every device Central lists is marked Central-managed at sync.
- Test Connection on a device page shows its result in a dialog, including what the device's cloud reports.
- Devices table: directly managed devices show a grey **N/A** for Cloud Status instead of a red Offline.
- A scheduled config backup run that fails partway is no longer started over from the first device.
- **Quieter, OS-managed logs.** At the default `info` level the backend now logs run summaries, state changes and problems, about 300 lines a day on a 40-device test fleet instead of about 6,800. Every ping sweep, device login, cloud token and API request moved to `debug` (API requests to `http`). Logs go to stdout only by default (`LOG_FILES` now defaults to `false`), and the OS rotates them: journald on bare metal, and on Docker Compose each container keeps five 10 MB files (Docker's default driver never rotated them). Bare-metal installs no longer write `/var/log/nethelper`; set `LOG_FILES=true` to keep files. See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#logs).
- The MAC vendor table is refreshed from the IEEE registry.
- The install guide is [`docs/INSTALL.md`](docs/INSTALL.md), and backup/restore, upgrades and key rotation are [`docs/OPERATIONS.md`](docs/OPERATIONS.md). The README installs from the release tarball, never a `git clone`.

### Fixed
- `LOG_LEVEL=http`, `verbose` or `silly` silenced most of the backend's log lines instead of adding detail.
- Application backup restore into the Docker Compose stack failed with `unrecognized configuration parameter "transaction_timeout"` (the image's `pg_restore` 17 against PostgreSQL 15 or 16). It now leaves out settings the server doesn't know.
- Juniper Mist: a list too long to read to the end now fails instead of coming back short, which for the device inventory could have released the rest of the organization's devices.
- Junos: a switch with NETCONF turned off refuses port 830, which NetHelper took for an unreachable switch, so it never fell back to the SSH CLI.
- Found after `0.9.1-beta.4`: the Ports tab showed an access point as plugged into a switch's uplink whenever the AP hung off a switch further down (its MAC is learned on every port on the way), so downstream switches listed an AP on their uplink. A port that LLDP/CDP or the other switch's own MAC shows leads to a switch now stays an uplink. Also, a client Aruba Central reports with IP `0.0.0.0` no longer shows that address; the switch's own ARP entry fills it.
- Found after `0.9.1-beta.5`:
  - Merging duplicate devices could keep a watched device in place of a switch, access point or gateway, which the next cloud sync then turned back into network gear. A mixed merge now keeps the network device, and a merge keeps the settings added in this release (offline alerts and their delay, category, SSH client reads).
  - A watched device whose address or MAC couldn't be updated stopped the rest of that run's updates.
  - The upgrade commands (new in this release, and the ones that will upgrade 0.9.1 itself): bare metal starts the old version again when the trees can't be swapped; after an upgrade that didn't come up healthy, the next one is refused instead of deleting `<tree>.previous`, the last version that worked; the health check reads a quoted, `::` or IPv6 `BIND_ADDRESS`. See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading).
  - On an install running a beta, `./install.sh --upgrade` and `nethelper-admin upgrade` without `--version` picked GitHub's latest full release (0.9.0), older than the install, and stopped. A pre-release install now moves to the newest release of any kind, as the update notice already offers.
- The automation builder opened a saved workflow as an empty canvas, and **Save** could send a stale copy.

### Security
- The backend's `engine.io` (6.6.13) and `socket.io-adapter` (2.5.9) use `ws` 8.23, closing two high-severity denial-of-service advisories on the live-update connection (GHSA-v775-f652-7rv6, GHSA-37g9-w4hg-h9qr); the frontend's `socket.io-client` is held to the same `ws`.
- Development dependencies only (not in the images): `cross-spawn` 7.1.2 in the frontend (GHSA-ghv9-86vm-4v8m).
- A stored secret stays with the server it was entered for: changing the host of the mail server, an SFTP destination, a webhook, a cloud integration or an automation **HTTP Request** step needs the secret typed again. Before, an operator could point an admin's HTTP Request step at another server and receive its stored header, and an admin could have a masked password sent to a server of their choosing.
- Hardening: application backups refuse a Git mirror folder whose name starts with `-` (`tar` would have read it as an option); email address checks no longer slow the backend down on very long input; device locations are limited to 255 characters; an enable secret can't contain line breaks; the update check caps the size of GitHub's answer; release tarballs unpack as root-owned and not group-writable.
- `ws` 8.23.1 (stricter WebSocket handshake parsing), with patch updates of `nodemailer`, `redis`, `express-rate-limit` and `cron-parser`.

### Upgrading from 0.9.0
- Take a backup first: Settings → App Backup → Run now. Migrations are forward-only.
- 0.9.0 has no upgrade command, so this upgrade is by hand: **Docker Compose**, run `deploy/install.sh` from the new release tree (it keeps your `.env` values); **bare metal**, follow "By hand" in [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading). From 0.9.1 on, `./install.sh --upgrade` and `nethelper-admin upgrade` do it.
- 14 migrations, applied when the backend starts; all add tables, columns or indexes. The index migration (`20261113180000_scale_indexes`) can take a few seconds per million stored device events.
- New optional settings, all with defaults (see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)): `PORT_CLIENTS_ENABLED` and `PORT_CLIENT_*`, `HEALTH_WATCH_ENABLED`, `UPDATE_CHECK_ENABLED`, `SLOW_QUERY_MS`, `BACKUP_FAILED_RETENTION_DAYS`, `DISCOVERY_SCAN_RETENTION_DAYS`, `DEVICE_SESSION_LIMIT`, `DEVICE_SESSION_MAX_WAIT_MS`, `DEVICE_API_STATUS_MIN_INTERVAL_MS`, `CX_REST_TIMEOUT`, `PING_MONITOR_ADAPTIVE`. `PING_MONITOR_TIMEOUT` defaults to 2 s; an `.env` that sets it keeps its value.
- Port Identity collection starts on its own (every 30 minutes) and signs in to switches that have a device credential, with read-only `show` commands or API reads. Turn it off under Settings → Data collection, or with `PORT_CLIENTS_ENABLED=false`.

## [0.9.1-beta.5] — 2026-12-04

The last beta before 0.9.1: quieter logs, and two Port Identity fixes found on real switches. Everything 0.9.1 brings since 0.9.0 is summed up under [0.9.1] above.

### Changed
- **Quieter, OS-managed logs.** At the default `info` level the backend now logs run summaries, state changes and problems, about 300 lines a day on a 40-device test fleet instead of about 6,800. Every ping sweep, device login, cloud token and API request moved to `debug` (API requests to `http`). Logs go to stdout only by default (`LOG_FILES` now defaults to `false`), and the OS rotates them: journald on bare metal, and on Docker Compose each container keeps five 10 MB files (Docker's default driver never rotated them). Bare-metal installs no longer write `/var/log/nethelper`; set `LOG_FILES=true` to keep files. See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#logs).
- The MAC vendor table is refreshed from the IEEE registry.

### Fixed
- **Ports tab: an access point no longer shows on a switch's uplink.** An AP's MAC is learned on every port on the way to it, so a switch with an AP further down listed that AP on its uplink, and the AP showed up in two places in **Where is…**. A port that LLDP/CDP or the other switch's own MAC shows leads to a switch now stays an uplink; an AP on its own port, trunk or not, is unchanged.
- **Ports tab: no more `0.0.0.0` addresses.** Aruba Central reports `0.0.0.0` for a client it saw without an address, which hid the address in the switch's own ARP table. Such a value now counts as none, for every cloud.
- `LOG_LEVEL=http`, `verbose` or `silly` silenced most of the backend's log lines instead of adding detail.

### Upgrading from 0.9.1-beta.4
- No database migrations and no new required settings. **Docker Compose**: `./install.sh --upgrade` from the `deploy` folder (the containers are recreated with the new log settings). **Bare metal**: `nethelper-admin upgrade`. Old files in `/var/log/nethelper` are no longer written and can be removed, unless you set `LOG_FILES=true`.

## [0.9.1-beta.4] — 2026-12-02

### Added
- **Turn ping off for a device, or a whole site.** A device NetHelper can't reach (a remote site's cloud-managed gear) no longer has to show "warning" with a ping alert: edit it and turn off **Ping this device**, or select devices on the Devices page and use **Ping → Stop pinging** (filter by location to select a site). Its status then comes from its cloud alone, its ping alert closes, its History marks it "not pinged", and System Status counts it apart from the ping monitor's load. Watched devices are always pinged.
- **Cisco Meraki (preview).** Add a Meraki organization under Settings → Cloud Integrations with a read-only dashboard API key. NetHelper syncs its devices and their status, backs up each device's settings and the organization, network and template settings as JSON snapshots (Meraki has no running-config; secrets are replaced by fingerprints), draws LLDP/CDP links on the Network Map, mirrors Meraki health alerts into Activity, and fills switches' Ports tabs from Meraki's client list. It only reads. Checked on one live organization with switches and access points; appliances, stacks and templates haven't been seen yet. Details: `docs/MERAKI.md`.
- **Cisco IOS switches on the Network Map's VLAN overlay.** The neighbor read now also reads the switch's VLANs (access ports, trunks with their native and allowed VLANs, VLAN names, and the VLANs it has an address on), so Cisco links take part in VLAN mismatch and island checks like AOS-CX ones. Checked on a Catalyst 3560E, together with Port Identity's IOS reader, which until now had only been built from Cisco's documentation.
- **Ports blocked by spanning tree are visible.** On AOS-CX switches the Ports and Live tabs mark a port that STP holds while it is up: "Blocked by STP: Root Guard" (or Loop Guard, BPDU Guard, PVID mismatch) as an error, and a healthy redundant link held in reserve as "STP backup path". Before, such a port looked up and forwarding, because the switch's interface table doesn't say STP blocks it.
- **Cloud integrations on System Status.** A panel per cloud integration shows its health (healthy, degraded, rate limited, failing), its API calls over the last hour by kind, the request quota the cloud reports with its reset time, the last success and error, the last sync and status refresh, owned devices and the event stream. It also says when a cloud counts more of its quota as used than NetHelper sent.
- **Last sync on Settings → Credentials.** Each cloud integration's card now leads with its last device sync (when, how many devices it listed, or why it failed and when it last worked). The connection test result moved under it.
- **Cloud alarms on their port.** An active cloud alarm whose text names a port (Central's "Switch X port 1/1/25 is blocked by STP…") shows on that port in the Ports tab, not only in Activity.

### Changed
- **Aruba Central: fewer requests when jobs start together.** Several jobs that needed a new access token at the same moment each asked for one; they now share a single request. A rate-limited request waits for the time Central gives (when it's under a minute) instead of a fixed 2 seconds, and a refused token request reports the rate limit instead of "Unable to connect".
- **Discovery recognises Cisco hardware.** A host whose MAC belongs to Cisco (including Meraki) counts as a known vendor, and importing it as a switch sets vendor Cisco and platform IOS / IOS-XE, so backups and tests use SSH without editing the device first. Juniper switches outside the curated prefix list now get vendor Juniper and platform Junos the same way.

### Fixed
- **Security: Socket.IO dependencies updated.** The backend's `engine.io` (6.6.13) and `socket.io-adapter` (2.5.9) now use `ws` 8.23, closing two high-severity denial-of-service advisories on the live-update connection (GHSA-v775-f652-7rv6, GHSA-37g9-w4hg-h9qr). The frontend's `socket.io-client` is held to the same `ws` by an override until `engine.io-client` allows it; the browser does not use `ws`.
- **Ports tab: a cloud-read uplink no longer shows as idle.** A switch read through its cloud lists only ports with clients on them, so a port leading to another switch or an access point, with nothing else behind it, showed as idle. It now keeps the uplink or AP kind its LLDP neighbor gives it.
- **Juniper Mist: a list too long to read to the end now fails instead of coming back short.** Mist reads stopped quietly after 100 pages (100,000 items). For the device inventory that could make a sync treat the rest of the org as removed and release those devices. Inventory, status, neighbors, wired clients, alarms and scope backups now fail with a clear error at that point; only the device stats that add IP and firmware to a sync still take what they got.

## [0.9.1-beta.3] — 2026-11-29

### Added
- **Devices list: what needs attention comes first, and an acknowledged outage reads differently.** With no sort chosen, the Network and Watched lists show offline devices nobody has acknowledged first, then warnings, then devices that are offline but acknowledged, then online ones (it used to put online first). Acknowledging a device's offline alert (Alerts page or the device's banner) now shows the device as a grey **Acknowledged** instead of a red Offline; it goes back to normal when the device answers again. It still counts as offline in the totals and the Offline filter.
- **Watched devices: keep an eye on things that aren't network gear.** Printers, cameras, IoT devices, servers and the like can now be added as *watched devices*. NetHelper only pings them: nothing signs in to them and they need no credential. Each gets a status, a History tab and an availability summary (share of time answering ping and number of outages over 24 hours, 7 days and 30 days), computed from the ping history NetHelper already keeps. The Devices page has a **Network / Watched** switch; fleet counts, backups, firmware, the Network Map and credentials keep meaning network gear.
  - **Watch from where the device was found**: a Discovery scan (one host, or select many and watch them together, each keeping its own category guess unless you pick one for all), a connected device on a switch's **Ports** tab, a **Where is…** result, or by hand with a name and an address.
  - **Connected to**: a watched device with a known MAC shows the switch port Port Identity last saw it on (with VLAN, PoE and your port label), and the Ports tab marks that client as watched with its status.
  - **The address follows the device**: when a switch's tables or a discovery scan show a watched MAC on another IP, NetHelper pings the new address and records the change, so a DHCP device that moved doesn't just read offline. Only when the MAC has exactly one address and no other device holds it.
  - **A MAC from the switches**: a device watched without a MAC (for example a host on another subnet, which a discovery scan sees without one) takes the one a switch sees on its address, so it gets *Connected to* and address following too. Discovery uses the same data to fill in a routed host's MAC and vendor, which also lets the Watch dialog guess its category.
  - **What it calls itself**: when a watched device speaks LLDP or CDP (an IP phone, many printers and APs), its Connected to card shows the name, kind and port it announces.
  - **Port moves**: when a watched device turns up on another switch port, its Activity says so ("Moved to Sw-2 1/1/5, was Sw-1 1/1/10"), and while it stays there its Overview says "Moved here from Sw-1 1/1/10, 5 min ago" under Connected to (just the port for a move on the same switch).
  - **Addresses behind a cloud-managed router**: a switch managed by Central or Mist is read through its cloud, which doesn't report the switch's ARP table, so a device that moved to a VLAN routed by such a switch kept its old address. An operator can now turn on **Also read its own tables over SSH** on that switch's Ports tab (AOS-S and Junos; read-only `show` commands with its device credential, for connected devices only). After **Read now** finds a watched device on a new port without an address, NetHelper reads every switch once more to find it, and the device's Overview says when its address isn't known and why.
  - **Alerts are opt-in per device** ("Alert when offline", off by default; also a bulk action), under a new rule, **Watched device offline** (warning, after 5 minutes offline; adjustable under Settings → Alerts). Each device can also pick its own delay: **as soon as it is offline** (about 3 minutes after it stops answering, for a camera you want to hear about quickly), the rule's default, 15 minutes or an hour (for a PC that takes a while to reboot); on the device page, in the Watch dialog, or for a selection as the Watched table's **Alert delay** action. Watched devices have their own category in the Activity feed, off by default so they don't crowd it; a watched device's Activity button shows it.
- **The ping monitor shows how it is doing, and keeps up in a mass outage.** With watched devices, the number of pinged devices can grow quickly, so:
  - **System Status → Ping monitor** (admins) shows how long each sweep takes against its interval (with the last hour as a chart), how much of every sweep goes to devices that are already offline, how many devices can go silent at once before sweeps fall behind, and an estimate of where the device count is heading.
  - **A sweep that can't finish in time changes its own rules** instead of running late: devices that answered last time are pinged first, and the rest get fewer attempts, then a 1 s timeout, then more pings at once. With the defaults, 150 devices going silent together used to stretch a sweep past its minute (600 took four); now about 2,400 fit. A device is still marked offline only after three missed sweeps. `PING_MONITOR_ADAPTIVE=false` keeps the old fixed rules.
  - Two new alerts about the monitor itself: **Ping sweeps running long** (three sweeps in a row over the interval, even on the loosest rules) and **Ping monitor near capacity** (a standing load over 6 hours, not a short outage). See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#ping-monitor-capacity).
- **NetHelper watches itself.** Six new alerts about the application rather than a device, checked every minute whether or not anyone has System Status open: **Scheduled work running long** and **Scheduled work stopped** (cloud sync, the cloud status refresh, the cloud alarm poll, topology and port client collection, config backup schedules, and the ping sweep stopping), **Low disk space** where backups and logs are written, **NetHelper responding slowly**, **Database near connection limit**, and **Live monitoring at its limit**. Each can be turned off under Settings → Alerts. See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#nethelpers-own-alerts).
- **System Status shows slow database queries** (admins): the PostgreSQL card counts queries that took longer than half a second (`SLOW_QUERY_MS`) in the last hour and day and lists the slowest.
- **Daily cleanup of leftovers.** A backup, automation run or discovery scan that was cut off by a restart no longer shows as running forever (and a cut-off discovery scan no longer blocks new scans): after a day it is marked failed. Failed backup entries and old discovery scans are now deleted after 90 days (`BACKUP_FAILED_RETENTION_DAYS`, `DISCOVERY_SCAN_RETENTION_DAYS`); the newest finished scan is always kept.
- **System Status → Scheduled work** (admins): how long each recurring job's last run took against the time between runs, with runs over the interval, failed and skipped in the last 24 hours. The Storage list now includes application backups and the Git mirror.
- **Port Identity reads Junos, AOS-S and Cisco IOS switches.** The Ports tab now lists connected devices on directly managed AOS-S and Cisco IOS/IOS-XE switches (over SSH) and on Junos switches (over NETCONF, also when Mist manages them; over SSH when NETCONF is off), not only AOS-CX and the clouds. Each read is one sign-in per switch: MAC table, ARP, port names and link state, LAG members. Run against a 2930F and an EX4000; the Cisco IOS reader follows Cisco's documented output and has not met a switch yet. A cloud-managed AOS-S switch is still read only through Central.
- **PoE on the Ports tab**: a port that is powering its device shows the draw and class, and a PoE fault is flagged (AOS-CX, AOS-S, Junos, Cisco IOS).
- **IP addresses from DHCP snooping**: where a switch has DHCP snooping on, its bindings give connected devices an IP even when the router that holds the ARP table isn't managed by NetHelper.
- **Set up email in the app: Settings → Notifications → Email server** (admins). Pick Gmail, Microsoft 365 or another server, sign in, and save; no restart and no editing the server's environment. **Check sign-in** connects and logs in without sending anything, and **Send test** sends one message to an address you choose, both checking what is typed before you save. When it fails, the message says what to change instead of repeating the server's error: a refused Gmail login points to app passwords, a TLS mismatch names the other port, a refused From address says the provider sends only from the sign-in address. Email channels' own **Test** gets the same explanations. Servers set with `SMTP_HOST` keep working and the card shows them read-only. The password is stored encrypted.
- **Settings → Data collection** (admins): turn Port Identity's collection on or off and set how often switches are read (5 minutes to 24 hours), without editing the server's environment. `PORT_CLIENTS_ENABLED=false` still turns it off for good and the page says so. While collection is off the Ports tab keeps what it has and says collection is off; labels and notes keep working. **Delete collected devices** removes every stored sighting and keeps the notes.

### Changed
- Test Connection on a device page opens its result in a dialog, which stays until closed and includes what the device's cloud reports, instead of a line under the button.
- **Discovery says what a host is to your inventory, not "conflict".** The Conflict column is now **In inventory**: a host you already have shows that device's name (an eye for a watched device), links to it, and offers **Open** instead of Import/Watch. Only a real disagreement is a warning: the same MAC at a different address than NetHelper has ("Pi, at 10.0.0.9"), or a known device's address answering with another MAC ("Address of Pi"). It is worked out from the device as it is now, so a watched device that followed its MAC to a new address reads as yours again.
- **Notification bursts become digests.** A channel sends its first five notifications in a minute one by one; when more arrive (a site going dark), the rest are sent as one digest a minute with the counts, the first titles and a link to Alerts, for alerts and cloud alarms alike. An alert that opens and resolves within the same held minute is left out. Webhooks receive the digest as `event: alert.digest`.
- **NetHelper's own alerts reach you while Redis is down.** Notifications for Scheduled work stopped or running long, low disk space, a slow backend, the database connection limit, live monitoring at its limit and an overdue application backup are now sent straight from the backend instead of through the job queue, which is often what stopped.
- **Much less time spent decrypting credentials.** Reading a stored credential used to cost about half a second of the backend's undivided attention per device, on every backup, topology read, port client read and live-monitor connect. Repeat reads are now immediate, which shortens those runs and keeps the app responsive while they run.
- **Faster on installs with a long history.** New database indexes for the device History tab, watched-device availability, Run History, the config backup list and the Activity feed, which each read more as events, runs and backups piled up. The upgrade builds them when the backend first starts, which can take a few seconds per million stored device events.
- Pruning old device events no longer runs as one long delete, and the port client cleanup no longer re-sorts every sighting on each collection run.
- Merging devices with a long history is given up to a minute to finish instead of five seconds.
- **Calmer when many devices change at once.** When a site goes dark or comes back, the alert counts are read from the database a few times instead of once per alert, live monitoring reconnects to the returning switches four per second instead of all in the same instant, device status changes reach open pages in batches, and a switch whose clients moved sends one update instead of one per client.
- A scheduled job that would start while its previous run is still going is now skipped (and counted on System Status) instead of running beside it. A run that has been going for three intervals (at least 10 minutes) no longer holds the job back: the next one starts and System Status counts the stuck one.
- NetHelper holds at most two short-lived sessions on one device at a time across backups, topology, port clients and polls (`DEVICE_SESSION_LIMIT`), so its own jobs can't fill a switch's login slots. Polling many devices at once reads four at a time.
- Aruba Central requests now time out after 30 seconds instead of waiting forever, and a rate-limited request (HTTP 429) to Central or Mist is retried once after the wait the cloud asks for.
- A scheduled config backup run that fails partway is no longer started over from the first device up to two more times.
- A scheduled backup of "all devices", topology collection and the duplicate-device check by shared IP address leave watched devices out.

### Fixed
- Junos: a switch with NETCONF turned off refuses port 830, which NetHelper took for an unreachable switch, so it never fell back to the SSH CLI. A refused NETCONF port now counts as "NETCONF is off" (found on an EX4000).
- A cloud read error stayed on a switch's Ports tab after the cloud answered again, when the switch's own tables were the source.

## [0.9.1-beta.2] — 2026-11-12

### Added
- **Off-host copies of application backups over SFTP.** Settings → App Backup can copy every archive to another server (a NAS, a backup host) after each run, with a password or private-key login. The server's host key is pinned on first use, uploads are size-checked before they get their real name, and the archive retention applies there too. Encrypted archives only. A failed copy raises the new **Application backup not copied off-host** alert and is retried on the next run.
- **Application backup overdue** alert: scheduled backups are on, but none has succeeded since the time two scheduled runs back. It runs on its own timer, so it also notices a schedule that stopped firing. Settings → App Backup shows the last success and the next scheduled run.
- **Port Identity: what's plugged into each switch port.** A new **Ports** tab on switch pages lists each port's connected devices (vendor, IP, hostname, the cloud's classification, 802.1X user) and how fresh each sighting is, read every 30 minutes from AOS-CX switches' MAC and ARP tables and from Aruba Central's and Juniper Mist's wired-client lists. Operators can label a port and record its location, owner and notes, with a history of every change; labels also show on the Live and Neighbors tabs. **Where is…** on the Devices page finds a MAC, IP or hostname across every switch. Read-only: nothing is written to switches or clouds. Junos, AOS-S (direct) and Cisco IOS switches aren't read yet, and their Ports tab says so; a switch that can't be read says what it needs (an IP address and a device credential), and a failed read is shown under the source that failed (the switch or its cloud). `PORT_CLIENTS_ENABLED=false` turns collection off; settings in [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md).
- **Vendor names for any MAC address**, from a table of the IEEE registry's public listings bundled with NetHelper (about 54,000 prefixes, refreshed each release). Connected devices on the Ports tab, discovery results and the address lookup now name the maker of almost any device, not only Aruba and Juniper gear. A cloud's own manufacturer guess is kept as the cloud's claim. Random (private) MAC addresses have no vendor.
- A browser smoke test (`e2e/`, run in CI by `.github/workflows/e2e.yml`): installs NetHelper with `deploy/install.sh`, signs in, adds a device, backs it up twice with a change between, checks the diff, and takes an application backup.

### Changed
- Every device Aruba Central lists is now marked as Central-managed at sync, so the Devices page's Managed chip reads Central instead of "unverified". An AOS-CX switch's own report of its Central connection still takes precedence.

### Documentation
- The install guide moved out of `deploy/README.md`: installing is now [`docs/INSTALL.md`](docs/INSTALL.md), and backup and restore, upgrading and key rotation are [`docs/OPERATIONS.md`](docs/OPERATIONS.md). The README's install steps use the release tarball instead of a `git clone` (a clone builds the images locally and can't use the one-command upgrade). The text the installer, the upgrade commands and the app print points at the new files.

## [0.9.1-beta.1] — 2026-11-11

The first beta of 0.9.1, for early testing: Cisco IOS switches, an update notice with a one-command upgrade for later releases, and fixes found after 0.9.0. Installs on 0.9.0 are not told about it (the update notice offers betas only to beta installs).

### Added
- **Update notice and a one-command upgrade.** Admins now see when a newer release is out: next to the version at the right of the status bar, and on the System Status page with a link to the release notes and the command to run. The server reads this project's public release list on GitHub once a day, anonymously and with nothing about your install in the request; `UPDATE_CHECK_ENABLED=false` turns it off. NetHelper never updates itself. On the server, `./install.sh --upgrade` (Docker Compose) and `nethelper-admin upgrade` (bare metal) move an install from a release tarball to the newest release: download and checksum the release, take an application backup, swap the trees (the old one is kept as `<tree>.previous`), restart and wait for healthy. If the new version doesn't start, the command says how to go back. The first upgrade from 0.9.0 is still by hand. See [`deploy/README.md`](deploy/README.md#upgrading).
- `npm run app:backup` (`backend/scripts/app-backup.js`) takes an application backup from the command line with the saved App Backup settings; the upgrade commands use it.
- **Cisco IOS and IOS-XE switches, managed directly over SSH**: connection test, config backups with diffs and schedules, firmware/model/serial/MAC from `show version`, and CDP/LLDP neighbors on the Network Map. One SSH path covers classic IOS and IOS-XE, with nothing to enable on the switch beyond SSH. The login must reach privilege 15; a device credential can carry an **Enable Secret** for a login that lands at `>`. First run on a Catalyst 3560E (IOS 15.0(1)SE2); IOS-XE and the enable path have not met hardware yet. See [`docs/hardware/IOS_NOTES.md`](docs/hardware/IOS_NOTES.md).
- Add a device credential without leaving the device: **Add credential** is the first entry of the credential list in Add Device, Edit Device and the Devices page **Credential** bulk action (operators and admins), and the new credential is selected for you.

### Changed
- Devices table: the Cloud Status column shows a grey **N/A** for directly managed devices instead of a red Offline chip, since no cloud platform reports on them.

### Fixed
- Application backup restore into the Docker Compose stack failed with `unrecognized configuration parameter "transaction_timeout"` and left the database as it was. The image's `pg_restore` 17 always writes that setting, which PostgreSQL 15 and 16 don't know. The restore now leaves out settings the server doesn't know, and its checks (also in `--dry-run`) print the server's version.

### Upgrading from 0.9.0
- One database migration (the credential Enable Secret), applied automatically when the backend starts. Take a backup first (Settings → App Backup → Run now). **Docker Compose**: run `deploy/install.sh` from the new tree (it keeps your `.env` values). **Bare metal**: follow "Upgrading" in [`deploy/README.md`](deploy/README.md). The new `./install.sh --upgrade` / `nethelper-admin upgrade` commands take over from the next release on.

## [0.9.0] — 2026-11-10

The first 0.9 release without a pre-release suffix: everything from `0.9.0-beta.1` to `0.9.0-beta.8` (below), plus the changes listed here. It is still pre-1.0, so behavior may change between minor versions, and automations remain experimental. What is supported and what has been tested on real equipment: [`docs/SUPPORT.md`](docs/SUPPORT.md).

### Added
- Device page **Live** tab (AOS-CX): **Mode** and **VLAN** columns, read from the switch and kept current by its notification stream. An access port shows its VLAN, a trunk its native and allowed VLANs, and a port in a LAG the LAG's VLANs. On a phone they appear under the port name.
- Devices page: a **Back Up** button in the selection toolbar (operators and admins) queues a config backup of the selected devices, including ones on other table pages. The status bar reports the run when it finishes (a single device's result, or a summary plus any failures for several), and devices with no per-device config (such as cloud-managed APs) are counted as skipped.

### Changed
- Status bar: the bar still shows every message, but its activity history now keeps only what you might have missed: errors, warnings, critical alerts, a lost connection, and the results of work you started that runs in the background (cloud sync, discovery, backups, automation runs, Network Map refresh, application backup, bulk connection tests). Confirmations of what you just did (saved, deleted, queued, started), "Connection restored", and warning or info alerts (such as "offline in the cloud", still with a View button) show in the bar for a few seconds and stay out of the history and its count. Those alerts remain on the alert bell, the Alerts page and the Activity feed.
- Status bar: with nothing to report it now shows NetHelper's state instead of "No new activity": **Ready** only while real-time updates are connected (the green dot on the right), otherwise Connecting…, Connection lost, reconnecting…, or Real-time updates unavailable. Its history is now titled Messages, to set it apart from the Activity feed.
- Status bar: a critical alert still pops up, and its history entry now goes away once the alert is acknowledged or resolved. "Connection lost" goes away when the connection comes back.
- Scheduled and automation-triggered config backups report only a failed run, and a manual run of several devices reports its summary and its failures, not each success.
- The app bar and status bar no longer show a "Beta" label.
- The release images are also tagged `latest` (pre-releases never moved it). `deploy/install.sh` and the Compose file keep using the exact version.

### Fixed
- Device page Live tab: a port description changed on the switch now shows up as it changes, instead of at the next full re-read (up to 10 minutes later).
- Status bar: the activity history now closes when you click anywhere outside it. A click to the right of it used to count as inside.

### Upgrading from 0.9.0-beta.8
- No database migrations and no new settings. Take a backup first anyway (Settings → App Backup → Run now). **Docker Compose**: run `deploy/install.sh` from the new tree (it keeps your `.env` values). **Bare metal**: follow "Upgrading" in [`deploy/README.md`](deploy/README.md).
- From an older beta, also follow the "Upgrading" notes of each version in between.

## [0.9.0-beta.8] — 2026-11-04

### Added
- Application backups: Settings → **App Backup** (admins) archives NetHelper itself on a schedule or on demand: the database, the config-backup files, and optionally the Git mirror repository, with optional passphrase encryption and retention by count and age. A failed run raises the new **Application backup failed** alert. Restore with `nethelper-admin restore` or `scripts/app-restore.js` (see `deploy/README.md` "Backup and restore"). The backend image now includes `pg_dump` 17; on bare metal, install `postgresql-client`.
- Network Map: a **VXLAN** overlay (Overlay → VXLAN) for AOS-CX switches read over REST: one tunnel per VTEP pair, with each VNI shown as carried, configured on one side only, or down, a VNI picker, and a tunnel details panel. A tunnel carrying the same VLAN at both ends joins that VLAN's islands, and a VTEP at another site appears on the site's map.
- Network Map VLAN overlay: switches whose neighbors come from Aruba Central now get their VLANs from Central too.
- Device page History tab: a config change opens its diff. Click a change window, its backup marker, or an entry in the new Config changes list under the chart (operators and admins, like backup contents).
- Devices page: **saved filters** (named filters, search and sort, kept per user on the server, from the table's Saved filters menu; every role manages its own), and a remembered view: the filters, search, sort, page and page size are in the URL, and opening Devices again returns to the last one.
- Device page: an **Image Information** card for AOS-CX switches lists the primary and secondary images with their versions, tags the booted and default one, and warns when the next reboot would load a different version. It shows what the last poll read (opening the page as an operator or admin reads it again, in the same switch session as the system information), with a Refresh button.

### Fixed
- Cloud sync: a device removed from Aruba Central or Mist kept the cloud's last status (usually "online") indefinitely, because sync only updated devices the cloud still listed. A sync now releases a device its integration no longer lists: it becomes a direct device monitored by ping, its cloud alerts resolve, its History tab shows "Removed from <integration>" in the cloud lane, and the sync's status bar entry says how many were released (also for the hourly sync). Only a successful, non-empty inventory read releases anything, and a device another integration listed in the same sync is treated as moved. A released device that reappears in the cloud is matched again by serial.
- Firmware Status: the Current column was always empty on AOS-CX (the switch names the field `current_version`); it is now **Running Version**. Polls also record the version on the device, so directly managed devices show up under Recorded versions, as that card said they would.
- Network Map VLAN overlay: AOS-CX access ports configured with a plain `vlan access` command were missing (AOS-CX 10.16 leaves `vlan_mode` empty on them), which on most switches was most access ports.

### Security
- Dependency updates: `joi` 18.3.1 (GHSA-4528-x5fx-h6hg, high: slow email-list validation) and `follow-redirects` past GHSA-mrwp-f3q8-3g9p (high: credentials could follow a redirect) in both tiers; also axios 1.21, nodemailer 10.3.1, redis 6.3.1, ws 8.22.1, express-rate-limit 8.7.2, cron-parser 5.10.3, Sass 1.107. `npm audit` is clean in both tiers.

### Upgrading from 0.9.0-beta.7
- Take a backup first: migrations are forward-only (from this release on, Settings → App Backup → Run now). **Docker Compose**: run `deploy/install.sh` from the new tree (it keeps your `.env` values). **Bare metal**: follow "Upgrading" in [`deploy/README.md`](deploy/README.md), and install `postgresql-client` (the server's major version or newer) for application backups.
- Four migrations, all additive: `20261104120000_topology_vxlan` (VXLAN columns on `DeviceTopologyState`), `20261104150000_saved_device_filters` (new table `SavedDeviceFilter`), `20261104180000_app_backup` (new tables `AppBackupConfig`, `AppBackupRun`), `20261104220000_device_firmware_images` (column `Device.firmwareImages`). New optional setting `APP_BACKUP_PATH` (defaults: `/data/app-backups` in Docker, `/var/lib/nethelper/app-backups` with the systemd unit); scheduled application backups are off until an admin turns them on.

## [0.9.0-beta.7] — 2026-10-30

### Added
- Settings → Cloud Integrations: the Aruba Central and Juniper Mist region pickers end with **Custom…**, for the API base URL of a private or dedicated instance that isn't listed. Use an `https://` URL: NetHelper sends the integration's API token to it.

### Changed
- Dependency updates (backend): bcryptjs 3 (new password hashes start with `$2b$`; existing ones keep working), redis 6, joi 18, qs 6.16.2. The release workflow uses docker/build-push-action 7 and docker/setup-buildx-action 4.

### Fixed
- Found by CodeQL: a Devices list request sorted by a built-in name such as `constructor` failed with a server error instead of using the default order, and saving a cloud integration whose base URL ended in a very long run of slashes could stall the server (admin only).

## [0.9.0-beta.6] — 2026-10-29

### Changed
- The repository is public. The docs no longer describe a private, invitation-only beta: `docs/BETA_NOTES.md` is now [`docs/SUPPORT.md`](docs/SUPPORT.md) (what's supported, what was tested on real equipment, what isn't supported yet), problems are reported as GitHub issues, and security problems through GitHub's private vulnerability reporting.
- The release images pull without a `docker login`. `deploy/README.md` downloads the release tarball with `curl` instead of `gh`.
- The app bar and status bar label follows the version: "Beta" on a beta build, "Pre-release" on another pre-release version, and nothing on a release.
- Phone layout (screens under 600px wide): no page scrolls sideways any more, and no button or filter is cut off at the screen edge.
  - Tables show each row as a card of label/value lines, keeping the columns that matter (for example name, type, status, IP and actions on Devices).
  - Page headers, toolbars and filter rows wrap. Tabs fit or get arrows. Stat tiles sit two to a row. Wide dialogs open full screen. Long values and error messages wrap instead of ending in "…".
  - On the device page, the Live tab's ports table shows port, link/PoE and rates.
  - The Network Map folds its toolbar behind an options button, and its details panel takes the full width.
  - The automation builder's palette and properties panel float over the canvas. Editing a workflow on a phone works but is easier on a larger screen.
- The app bar title no longer gets cut to "Net…" on narrow screens, and on phones the theme picker is in the account menu.
- Tighter spacing everywhere: table rows are shorter and cells narrower at the sides, and on phones lists, fields, cards, page margins and grid gaps are tighter still. The Classic theme was already compact and is unchanged.
- Less wrapping:
  - Table headers stay on one line, and so do short values such as status, IP address, size and date.
  - Last Seen reads "5 min ago" instead of "less than a minute ago".
  - On Devices, the Managed chip shows just Central, Mist, Local or Direct. An unverified one has a "?" and says so in its tooltip.
  - On wide tables, the Actions column stays pinned at the right edge.
- On phones:
  - Toolbar and header buttons are icons, with their name as a tooltip. The page's main action keeps its label.
  - The one-line description under a page title is hidden.
  - Table footers show the range and pager without the page-size picker.

### Fixed
- The sign-in page footer showed a broken character instead of ©.
- `docs/SUPPORT.md` (formerly the beta notes) listed alert notifications, device groups and status history as unsupported; they all work.

## [0.9.0-beta.5] — 2026-10-25

### Added
- Notification channels can also send cloud alarms (Settings → Notifications → "Also send cloud alarms"): one message when Aruba Central or Juniper Mist raises an alarm and one when it clears, at the channel's minimum severity, optionally only for named alarms such as Port Flap. Only alarms from the last hour are sent, so upgrading or restarting doesn't send old ones.
- Device page: a banner with the device's unresolved alerts (worst severity first, linking to the Alerts page filtered to the device), a Recent Automation Runs card on the Overview once an automation has run against it (linking to Run History filtered to the device), and an Activity button that opens the Activity feed filtered to the device.
- Alerts and Run History take a `?deviceId=` filter, shown as a chip you can clear.

### Changed
- Themes: text in the Light theme's orange and in the Light and Classic warning colors is now readable (at least 4.5:1). Orange text, links and outlines use a darker orange, and warning banners, chips and icons a dark amber instead of yellow on pale yellow. The brand orange stays as the app bar and button fill.
- A cloud-managed device its cloud reports offline, whose IP address another device now holds, shows as offline instead of warning. NetHelper stops pinging it (the reply is the other device's), its page names the device that has the address, and its History ping lane shows no data from then on.
- `automation:completed` socket events carry the run's `deviceId`, like `automation:started`.
- Dependency updates: Vuetify 3.13.7, Chart.js 4.6.1, Sass 1.106, ESLint 9.39 (frontend); nodemailer 10.2.1, dotenv 18.0.9 (backend).

### Fixed
- Dashboard: the four status tiles had text close to their fill color: dark text on the Classic theme's blue, green and red tiles, white on the Dark theme's green, red and yellow ones, and a View Details link in the tile's own color. Each tile now uses black or white text, whichever reads better on its fill.

### Security
- Changing your password, or an admin resetting it (Users page or `npm run user:manage`), now ends every other session at once. Before, access tokens already issued kept working for up to an hour (`JWT_EXPIRES_IN`). Open real-time connections from those sessions are dropped too. Tokens issued before the upgrade stay valid until they expire.
- Backend: `body-parser` 1.20.9, fixing a denial of service from extra bytes after a compressed request body (GHSA-27r3-jxmh-p828, high). Bull's `uuid` is held at 11.1.1 (GHSA-w5hq-g745-h8pq, moderate; Bull calls only `v4()`, so it was not reachable). `npm audit` is clean in both tiers.
- Frontend image: nginx 1.30 (stable) instead of 1.27, whose image had not been rebuilt since June 2025 and so carried 16 months of unpatched nginx and Alpine fixes.

### Removed
- Frontend: the unused FullCalendar packages (left over from the removed Schedule page).

### Upgrading from 0.9.0-beta.4
- Take a database backup first: migrations are forward-only. **Docker Compose**: run `deploy/install.sh` from the new tree (it keeps your `.env` values). **Bare metal**: follow "Upgrading" in [`deploy/README.md`](deploy/README.md).
- Two migrations, both adding columns with defaults: `20261025120000_user_token_version` adds `User.tokenVersion`, and `20261025180000_notification_cloud_alarms` adds `cloudAlarms`/`cloudAlarmNames` to `NotificationChannel` (off for existing channels). No new settings or environment variables.
- Nobody is signed out by the upgrade: tokens issued by beta.4 stay valid until they expire.
- To get cloud alarms such as Central's Port Flap by email or webhook, edit a channel under Settings → Notifications and turn on **Also send cloud alarms**.

## [0.9.0-beta.4] — 2026-10-24

### Added
- **VLANs on the Network Map**: pick a VLAN and the map lights the links that carry it, dashes the links where both switches have it but one side doesn't allow it, marks the devices that route it, and outlines devices that carry it but have no layer-2 path to any of them. **VLAN mismatches** marks every link with a VLAN missing on one side or differing untagged VLANs; click a link for its details. VLANs are read with the neighbors on each topology refresh, from AOS-CX switches (over REST) and Mist switches; other platforms show "no VLAN data" rather than a guess. The selected VLAN stays in the address (`?vlan=20`), so a view can be shared.
- **Activity** page (`/activity`, in the menu): a rolling feed of what happened to your devices lately, newest first, grouped by day. It shows ping and cloud status changes, restarts, config changes found by backups, and device alerts opening and clearing. Port link and PoE changes are available as a filter but off by default, and repeated changes on the same device or port within ten minutes are folded into one "flapping" line. Filter by kind, vendor or device; it updates live. `GET /api/v1/activity`.
- **Cloud alarms in the Activity feed**: the alarms Juniper Mist and Aruba Central raise (optics, PoE, fans and power, OSPF/BGP peers, IPsec and uplinks, loops, DHCP/DNS failures, and more) appear in the feed, with when Central cleared them and why. When Central cleared an alert on its timer, the feed says the problem may not be fixed. Read-only: nothing is acknowledged or cleared in the cloud. Alarms are tied to a device when NetHelper can tell which one; otherwise they show their site. Types that repeat what NetHelper already shows (device offline/online, restarts) are left out. Mist raises only the alarm types enabled in its org alarm template. New settings `CLOUD_ALARMS_ENABLED`, `CLOUD_ALARM_INTERVAL` (5 minutes) and `CLOUD_ALARM_RETENTION_DAYS` (30).

- **Alert notifications by email and webhook** (Settings → Notifications, admins): send alerts to email recipients or a webhook (Slack, Teams, or any JSON receiver) with a minimum severity and, optionally, only some rules. Each channel gets one message when an alert opens and one when it resolves, never for repeats; failed deliveries are retried and shown on the channel, and **Test** sends a sample. Webhook URLs and headers are stored encrypted and never shown again. Email needs `SMTP_HOST` (and `SMTP_USER`/`SMTP_PASS` if your server wants a login); `APP_BASE_URL` sets the link in messages.
- **Device groups** on the Devices page: **Groups** lists them with their device and automation counts, creates and renames them (operators), deletes them (admins), and "Show devices" filters the table to one. Select devices in the table and choose **Group** to add them to a group (type a new name to create one) or take them out. The table has a Group filter, including "No group". Automations' Manual and Schedule targets and their Alert and Configuration Change filters use these groups; until now they could only be made through the API. `POST /devices/groups/:id/members`, `GET /devices?group=`. (#26)
- **System Status** tiles show each figure's peak over the last hour beside its graph (hover for when it happened).
- **Firmware Status** shows the firmware version every device last reported (from cloud sync, status refreshes and polls) without polling anything, with a count per version. (#25)

### Changed
- **Firmware Status** is linked from the Devices page header; until now it could only be opened by typing its address. Settings drops its two empty tabs (General, Advanced) and gains **Connection Test** (operators and admins): the manual device connection test that used to live at an unlinked address, which now opens this tab. The test was marked "Admin Only" but has always been open to operators. (#25)
- Frontend toolchain: Vite 8 (Rolldown bundler; production builds take about a fifth of the time), `@vitejs/plugin-vue` 6 and vue-router 5. Production bundles still drop `console.log`/`info`/`debug`, now through Rolldown's pure-function tree-shaking (Vite 8 no longer applies the old esbuild setting). (#39, #40)
- The dashboard's **Recent Activity** card shows the newest items of the Activity feed. It used to list devices by when they were last seen, and only those on the Devices table page that was loaded.

### Fixed
- The cloud status refresh no longer rewrites every cloud-managed device row each time it runs (every 5 minutes, and as often as every 30 seconds with the Mist event stream). It records one time per integration instead, so a large Mist org no longer churns the device table, and a device's `updatedAt` again means its record changed. (#50)
- The device page's **Last Seen** card keeps "Confirmed by <cloud> N minutes ago" current while the page is open: each status refresh now tells open pages when it read the cloud. (#46)
- The **History** tab no longer draws a slower reply for an older range under the newer range's toggle (switching 30 days → 24 hours quickly), and it reloads every 5 minutes while visible so the window keeps reaching "now". (#52)
- "Who has this address?" no longer shows a lookup that finished after you moved to another device on that device's banner. (#52)
- The dashboard no longer reloads the whole device inventory every 30 seconds. Its cards read the server's status counts, refreshed a few seconds after status changes arrive and every 5 minutes otherwise (paused while the tab is hidden). Settings → API Credentials no longer loads every device on each visit; the credential test dialog reads only that credential's devices when it opens. (#51)
- Firmware Status's error message can be closed again, and button and title icons have their usual gap before the label. (#27)
- The device page no longer shows "Failed to Load Device" when the API rate limit is hit; it waits and loads again on its own, as the Devices table does.

### Removed
- Four device API routes that could never succeed, because no cloud provider implements them: `PUT /devices/:id/configuration`, `POST /devices/:id/backup`, `POST /devices/:id/command` and `GET /devices/:id/stats`. Backups run through `POST /backups/run`, and NetHelper never writes configuration to devices. Also removed: frontend service methods for routes that don't exist, two empty files, and socket listeners for events the server never sends. One of those listeners would have written a device back to the API from every open browser if the event had ever been sent. (#28)

### Upgrading from 0.9.0-beta.3
- Take a database backup first: migrations are forward-only. **Docker Compose**: run `deploy/install.sh` from the new tree (it keeps your `.env` values). **Bare metal**: follow "Upgrading" in [`deploy/README.md`](deploy/README.md).
- Four migrations: `20261023120000_cloud_status_check` adds the `CloudStatusCheck` table (one row per cloud integration), `20261023150000_notification_channels` adds `NotificationChannel`, `20261024041008_cloud_alarms` adds `CloudAlarm`, and `20261024120000_topology_vlans` adds the VLAN columns to `DeviceTopologyState`.
- Cloud alarms are on by default (`CLOUD_ALARMS_ENABLED`, `CLOUD_ALARM_INTERVAL`, `CLOUD_ALARM_RETENTION_DAYS`; see [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)).
- The Network Map shows VLANs after the first topology refresh on the new version (scheduled every 6 hours, or **Refresh topology** on `/map`).
- Email notifications read `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` and `APP_BASE_URL`. Docker Compose now passes them from `deploy/.env` (see `deploy/.env.example`); on bare metal add them to `/etc/nethelper/backend.env`. `SLACK_WEBHOOK_URL` was never used and is gone from the examples: use a webhook channel instead.

## [0.9.0-beta.3] — 2026-10-22

A device History tab and "who has this address?" lookup, a System Status page for admins, a Configuration Change automation trigger, a per-user API rate limit, and fixes from a review of the changes since beta.2. Scope and limitations are unchanged: see the beta notes (now [`docs/SUPPORT.md`](docs/SUPPORT.md)).

### Added
- **Device History tab**: a timeline per point of view (ping from NetHelper, the device's cloud) and a combined lane that shows when they disagreed (answers ping while the cloud says offline, or the reverse), over 24 hours, 7 days or 30 days. Config backups are marked across all lanes; a backup that found a change shades the window the change happened in. Cloud-reported restarts are marked too. Ping states are recorded from this release on, so earlier time shows as no data. `GET /devices/:id/history`.
- The device page's **Last Seen** card says when the device was last confirmed alive and by whom (ping, its cloud, or a connection test). A ping reply while the cloud reports the device offline doesn't count as a confirmation, because the address may belong to another device. When ping and the cloud disagree, the card's corner shows ping's own last reply, linked to the History tab.
- Ping-vs-cloud disagreement on the device page is a warning banner instead of a grey caption. When the cloud reports the device offline but its address answers ping, and another device in NetHelper with the same IP is online, the banner names and links that device as what answers. When no such device explains the ping, a "Who has this address?" button in that banner looks the address up: each cloud's devices and clients seen with that IP (Mist and Central; with the switch port or AP a client is on), the host's neighbor table (the answering MAC and its vendor), LLDP/CDP neighbors and the latest discovery scan. The MAC holding the address, from the neighbor table or else from a cloud's client record, is compared with the device's own. It sends nothing to the address, and each cloud costs a few filtered queries, not an inventory read.
- **Configuration Change automation trigger**: an automation can run when a device's config backup differs from its previous successful one (never on a device's first backup), optionally only for some artifact kinds (CLI, structured) or device groups. The run gets the device, and its trigger step reports both backups and which kinds changed. Run history shows these runs as "config-change". Detection follows the backup schedule, so a change is noticed at the next backup, not when it is made.
- **System Status page** (admins, `/system`): click the version at the right of the status bar, or System Status in the menu. It shows how the NetHelper server is doing, updating live: CPU, memory and event-loop lag of the backend process; API requests per minute with error counts and latency; connected sockets and users; every job queue's waiting, active, delayed and failed jobs and how many finish per minute; PostgreSQL size, connections and largest tables; Redis memory and clients; free disk for backups and logs; usage counts (devices by status and vendor, users, alerts, the last 24 hours of automation runs, backups and device events); and the state of live monitoring and cloud event streams. Charts cover the last hour, kept in the server's memory (lost on a restart). A source that can't be read shows its error and the rest still report. New optional setting `SYSTEM_SAMPLE_INTERVAL_MS` (default 5000).

### Changed
- Dependency upgrades, including major versions of helmet (8), express-rate-limit (8) and dotenv (18) in the backend, and vitest (5) and jsdom (30) for frontend tests, plus grouped minor and patch updates in both tiers and newer GitHub Actions.
- "Who has this address?" is now for operators and admins only: it spends the cloud's API quota and shows cloud client records (hostnames, MACs, ports) that viewers don't otherwise see.

### Fixed
- Editing an API credential and saving without retyping its API key replaced the stored key with the literal text `***`. A secret left blank, or sent back as its mask, now keeps its stored value, and the API Key field is masked like Password and Secret.
- A cloud integration whose credentials could no longer be decrypted (for example after `ENCRYPTION_KEY` changed without `npm run key:rotate`) was skipped by sync without a word, and the next full sync even resolved its "Cloud sync failed" alert as if it had recovered. Sync now raises that alert for it, saying why, and when no integration can be loaded the scheduled sync runs anyway and says so instead of skipping itself quietly.
- The History tab showed "No data" for a device whose ping and cloud states hadn't changed for longer than `DEVICE_EVENT_RETENTION_DAYS` (30 days), because the daily prune deleted its only state event. The prune now keeps each device's newest ping and cloud state event regardless of age.
- The device page's Last Seen card didn't update on an open page: live status updates dropped the cloud's last-seen and checked times, and the ping monitor never sent its last reply time. Both reach the page now.
- "Who has this address?" on Aruba Central read the whole client list (up to 21 API calls) on every click. It now stops at the first connected client holding the address, and a cloud's answer for an address is reused for a minute and shared by lookups running at the same time.
- In development, a long-running `npm run dev` kept showing the version it started with after a release bump; the dev server now restarts when `frontend/package.json` changes. Builds were never affected.
- The API rate limit counted requests per client IP, and behind nginx or the dev proxy (without `TRUST_PROXY`) every user shares one IP, so one busy browser could make the whole Devices list fail for everyone with "Too many requests". It now counts per signed-in user (per IP only for requests without a valid token), and a 429 is JSON with `Retry-After`. When it does happen, the Devices table keeps the rows it already shows, says when the API takes requests again, and retries on its own. The default `RATE_LIMIT_MAX_REQUESTS` goes from 300 to 1000 per 15 minutes: one person's busy session measured about 150, and all of a user's tabs now share one count.
- A "Cloud sync failed" alert for a cloud integration that stopped syncing stayed open forever, because only that integration's next successful sync cleared it. This covers an integration that was deleted or deactivated, and the `ARUBA_CENTRAL_*` environment fallback once a Central integration exists in Settings. Deleting or deactivating an integration now resolves its alert, and every scheduled sync resolves the alerts of integrations it no longer runs.

### Upgrading from 0.9.0-beta.2
- Take a database backup first: migrations are forward-only. **Docker Compose**: run `deploy/install.sh` from the new tree (it keeps your `.env` values). **Bare metal**: follow "Upgrading" in [`deploy/README.md`](deploy/README.md).
- Viewers lose the "Who has this address?" button (`GET /devices/:id/address-lookup` is now operator+).
- An install that sets `RATE_LIMIT_MAX_REQUESTS` keeps its value; remove it (or raise it) to get the new default of 1000. Older `.env` files copied from `.env.example` before 0.9.0-beta.1 may still say 100.
- One migration, `20261022120000_device_seen_sources`, adds three columns to `Device` (`pingLastSeen`, `cloudCheckedAt`, `cloudLastSeen`).

## [0.9.0-beta.2] — 2026-10-21

Fixes from the first round of beta feedback, a one-step Docker Compose installer, and the first release with prebuilt images and a release tarball. Scope and limitations are unchanged from 0.9.0-beta.1: see the beta notes (now [`docs/SUPPORT.md`](docs/SUPPORT.md)).

### Upgrading from 0.9.0-beta.1
- Take a database backup first: migrations are forward-only. One migration, `20261021120000_device_api_test_status`, adds four columns to `Device` and runs on start.
- **Docker Compose**: if `deploy/.env` sets `NETHELPER_VERSION` (the 0.9.0-beta.1 `.env.example` did), delete that line, or the old version stays pinned. Then run `deploy/install.sh` from the new tree; it keeps your `.env` values. To pull the prebuilt images while the repository is private, first run `docker login ghcr.io` with a GitHub token that has `read:packages`; without it, the installer builds the images on the host.
- **Bare metal**: follow "Upgrading" in [`deploy/README.md`](deploy/README.md). The release tarball includes the built UI, so the frontend build step can be skipped. The new `nethelper-admin` helper is optional.
- **API**: `GET /device-api/:id/info` and `GET /device-api/:id/firmware` are removed (use `POST /device-api/test/:deviceId` and the device pollers). `POST` and `PUT /devices` ignore fields other than the editable ones, listed under Fixed below.

### Deployment
- **One-step Docker Compose install**: `deploy/install.sh` checks Docker and Compose, creates `deploy/.env` with generated secrets (it fills in only empty required ones and never changes a set value), pulls the release images or builds them locally, starts the stack, waits until it is healthy, and creates the first admin. Run it again to upgrade. `--host-network` sets up the L2-discovery override, `-y` runs it unattended, and `--env-only` only writes `deploy/.env`. It doesn't install Docker, set up TLS, or take backups.
- **Release artifacts**: pushing a `v<version>` tag publishes the backend and frontend images to GHCR (`ghcr.io/bryanbuck/nethelper-*`) and a GitHub release with `nethelper-<version>.tar.gz`, which includes a prebuilt UI so bare-metal installs skip the frontend build (`.github/workflows/release.yml`). Pulling needs `docker login ghcr.io` while the repository is private; without it the installer builds locally.
- **Bare metal**: `deploy/systemd/nethelper-admin` writes `/etc/nethelper/backend.env` with generated secrets (`init-env`), and runs the user CLI (`users`) and key rotation (`rotate-key`) as the service user. It replaces the long `sudo -u nethelper sh -c 'set -a; …'` commands.
- `npm run user:manage -- create-admin --if-no-users` does nothing when users already exist, and `count-users` prints how many there are.
- Compose images are now named `${NETHELPER_REGISTRY:-ghcr.io/bryanbuck}/nethelper-backend|frontend`, for local builds too.

### Fixed
- `deploy/.env.example` set `NETHELPER_VERSION`, so after an upgrade a copied `.env` kept the old version: the UI showed it, and pulls would fetch the old images. It is now unset by default and follows the tree; `install.sh` warns when an old pin differs from the tree.
- Device page: **Configure**, **Check Firmware** and **Backup Config** did nothing ([#1](https://github.com/bryanbuck/nethelper/issues/1)). The header now has **Test Connection** (a Details link opens the full test), **Refresh System Info**, **Back Up Now** and **Edit**, which opens the same edit dialog as the Devices table. The duplicate Quick Actions card is gone. Back Up Now and Edit are for admins and operators.
- Devices table: pagination and column sorting did nothing ([#5](https://github.com/bryanbuck/nethelper/issues/5)). `GET /devices` now returns one page when given `limit` (with `page`, `sortBy`, `sortOrder`), the matching-row count and a fleet-wide status summary for the page's cards. Search also matches model, location and MAC. Pickers elsewhere (backups, credentials, automations, firmware) load the whole inventory instead of the Devices page's filtered page ([#24](https://github.com/bryanbuck/nethelper/issues/24)).
- Devices table: the row menu's **Reboot**, **Device Info** and **Remove** did nothing ([#2](https://github.com/bryanbuck/nethelper/issues/2)). **Remove** deletes the device (admins, with a confirmation); Reboot, Device Info and the bulk **Reboot Selected** are gone, since NetHelper doesn't write to devices.
- Buttons were shown to roles the API refuses ([#6](https://github.com/bryanbuck/nethelper/issues/6)): adding, syncing, editing, testing and polling devices, discovery scans and imports, and credential actions are hidden from viewers; cloud integration add/edit/test/delete and the Git mirror are admin-only.
- Settings: one error appeared in all three sections, and non-admins always saw a 403 ([#7](https://github.com/bryanbuck/nethelper/issues/7)). Each section keeps its own error.
- Devices table: **Export CSV** and **Export Selected** did nothing ([#10](https://github.com/bryanbuck/nethelper/issues/10)). Export CSV writes every device matching the search and filters; Export Selected writes the selection, across pages.
- Devices table: clearing the search with its X left the table filtered ([#11](https://github.com/bryanbuck/nethelper/issues/11)).
- Device type shown or matched by display name ([#12](https://github.com/bryanbuck/nethelper/issues/12)): the Recent Activity icons and its stray `"` separator, the device page's Device Type card, and the Devices table's Performance column (removed: none of its fields exist).
- Devices table: API Status showed the shared credential's last test on every device using it ([#18](https://github.com/bryanbuck/nethelper/issues/18)). Each device now records its own last test (`Device.apiTestStatus`, `apiLastTested`, `apiResponseTime`, `apiError`; migration `20261021120000_device_api_test_status`), cleared when its credential changes.
- Automations page: the list, stats and loading state never updated ([#4](https://github.com/bryanbuck/nethelper/issues/4)).
- Dashboard: the status cards weren't clickable and their links were ignored ([#8](https://github.com/bryanbuck/nethelper/issues/8)); **Create Automation** opened the 404 page ([#9](https://github.com/bryanbuck/nethelper/issues/9)). A Dashboard card opens the Devices page filtered by that status; on the Devices page the cards filter the table in place (click again, or Total, to clear).
- Device page: system info was polled on every visit, showing a warning for devices nothing can poll and opening a device session each time ([#17](https://github.com/bryanbuck/nethelper/issues/17)). It now polls on load only when a local reader, an IP address and a linked credential exist (`GET /devices/:id` returns `systemPoll`); otherwise the System Information card says why (cloud-only device, no direct transport, no IP, no credential), and **Refresh System Info** is hidden.
- Device page: the type-specific card read fields that don't exist and printed the raw type, e.g. "access_point Information" ([#3](https://github.com/bryanbuck/nethelper/issues/3)). It is replaced by **Platform & Access**: vendor, platform, linked credential, the device's last connection test, groups, and the hardware details its cloud reports (part number or SKU, hardware revision, persona, role, deployment).
- Add and Edit device forms required an IP address and a location, so cloud-synced devices without one couldn't be edited at all ([#13](https://github.com/bryanbuck/nethelper/issues/13)). Location is optional in both; the IP is required when adding a device and when editing a directly managed one. A blank field is stored as empty.
- `PUT /devices/:id` wrote any field in the request body, so a `status` field gave a 500 and an operator could set system-owned columns such as cloud ownership, ping state or metadata ([#14](https://github.com/bryanbuck/nethelper/issues/14)). `POST` and `PUT /devices` now write only the fields a person edits (name, type, vendor, platform, model, IP, MAC, location, serial, management mode, cloud integration, credential). Cloud sync also keeps a new device's last-seen time and cloud ownership, which it used to drop until the next sync.
- Device API Testing: the manual test offered AOS Switch, Instant AP and Aruba Controller, which always failed, and didn't offer Junos ([#19](https://github.com/bryanbuck/nethelper/issues/19)). It now takes a platform (AOS-CX, AOS-S, Junos, IOS / IOS-XE) from `GET /device-api/supported-types` and is routed like a stored device of that platform: REST, NETCONF then SSH, or SSH. The Supported Platforms list shows which transports each is tested over, and Recent Tests records failed tests too.
- Device page: the connection test **Details** dialog re-ran the test, showed a cloud-only result as a failure, and failed silently loading device info for SSH devices ([#20](https://github.com/bryanbuck/nethelper/issues/20)). It shows the result beside the button (**Test Again** runs a new one), a cloud-only result is shown as information, and the device and firmware details come from the test itself. `GET /device-api/:id/info` and `/firmware`, which skipped the transport routing, are removed; the device page's System Information uses the poller.
- Automation builder: a node added to (or duplicated in) a saved automation reused an existing node's id, so it merged into that node or took over its connections ([#21](https://github.com/bryanbuck/nethelper/issues/21)). New nodes now get an id the workflow doesn't use yet.
- Automation builder: the status chip said **Active** for every valid workflow, including drafts that will never run; it now follows the automation's active state ([#22](https://github.com/bryanbuck/nethelper/issues/22)). Workflow Settings dropped its **Enable workflow** checkbox, which set a hidden flag that made Run Now fail and schedules and alert triggers skip the automation; saving from the builder turns that flag back on. The dialog's **Cancel** now discards its edits, and **Save** applies them to the workflow (the workflow's own Save stores them) instead of saying "Settings saved".
- Automation builder: the node dialog's **Test** button did nothing and is gone; Run Now and Deploy check every node ([#23](https://github.com/bryanbuck/nethelper/issues/23)). **Deploy** after a failed save no longer activates the previously saved version and reports success.
- Config Backups: **Compare** offered only the backups that happened to be on the table's current page, often just the one clicked ([#15](https://github.com/bryanbuck/nethelper/issues/15)). It now loads the device's (or cloud scope's) last 200 successful backups when it opens.
- Every "All devices" backup run put one error in the status bar per Mist AP, burying real failures ([#16](https://github.com/bryanbuck/nethelper/issues/16)). A device whose platform has no per-device config (its config lives in the cloud scope backups) is still recorded on its backup row, but it is left out of the status bar and counted apart: "Backup run finished: 12/12 device(s) backed up, 80 skipped (no per-device config; see Cloud Scopes)". `backup:failed` carries `unsupported: true` for such a device, and `backup:run:completed` an `unsupported` count.

### Known issues
- The Firmware Status and Device API Testing pages aren't in the navigation, and two Settings tabs are empty ([#25](https://github.com/bryanbuck/nethelper/issues/25)).
- There is no UI to manage device groups, which automation triggers and targets use ([#26](https://github.com/bryanbuck/nethelper/issues/26)).
- The Firmware Status page's error can't be dismissed, and some buttons lack their icon spacing ([#27](https://github.com/bryanbuck/nethelper/issues/27)).

## [0.9.0-beta.1] — 2026-10-20

First packaged release, for a private in-house beta. Covers everything built so far, hardened and packaged for deployment. See the beta notes (now [`docs/SUPPORT.md`](docs/SUPPORT.md)) for scope and known limitations.

### Features
- Multi-vendor inventory and status across cloud planes (Aruba Central, Juniper Mist; several integrations at once, including several tenants of one provider) and directly managed devices (AOS-CX REST, AOS-S SSH, Junos NETCONF with SSH fallback).
- Configuration backups: scheduled and on-demand, SHA-256 change detection, unified diffs, retention, and an optional Git mirror.
- Network discovery (nmap sweep, MAC OUI and port fingerprinting, cross-check against cloud inventory).
- ICMP status monitoring for directly managed devices.
- Users page for admins (create, change role, reset password, delete), and self-service password change.
- Automation builder (**experimental**).

### Security
- No self-signup: `POST /auth/register` is admin-only and issues no tokens. First admin: `npm run user:manage -- create-admin`.
- Passwords at least 12 characters; failed login/refresh/change-password attempts are rate-limited; login timing no longer reveals whether an account exists; logout and password changes revoke refresh tokens.
- Startup configuration validation; no fallback encryption key; `npm run key:rotate` to re-encrypt stored secrets.
- CORS from configuration, not hardcoded hosts; `TRUST_PROXY`; smaller body limit; 5xx details hidden in production.
- Backup contents (full device configs) restricted to admins and operators; log redaction of secret-looking fields; Git mirror settings validated against command injection.
- Deleting a user no longer cascade-deletes the cloud integrations, credentials, and Git mirror config they created; ownership moves to another admin.
- Dependency updates for advisories in production packages: `proxy-addr` (client IP spoofing behind a trusted proxy, which the login rate limit relies on), `compression` (denial of service), `follow-redirects` (credential headers kept across redirects), and `vue`.
- Removed `scripts/test-login.js` (printed the password it tested and part of the stored hash) and the obsolete `scripts/test-cx-api.js`; `npm run user:manage` covers account problems and **Test Direct Connection** covers switches.
- `SECURITY.md`: how to report a vulnerability, and the security model.

### Documentation
- `docs/GETTING_STARTED.md`: the first hour after an install (clouds, devices, credentials, backups, status, users), with the account rights each platform needs.
- `deploy/README.md`: a per-platform device-account table and a same-host TLS recipe for the Docker install.

### Deployment
- Docker images for backend and frontend, Docker Compose stack (with a host-network option for L2 discovery), and a sandboxed systemd unit plus TLS nginx site for bare metal. Runbook: [`deploy/README.md`](deploy/README.md).
- `GET /health/ready` (database and Redis), migrations applied automatically on start, JSON logs to stdout in production, size-rotated log files. The probes also answer through the bundled nginx (`:8080/health`) and the bare-metal site.
- Node.js 22+ is required (Node 20 is end-of-life, and the `ping` package needs 22). Bare metal: NodeSource's Node 22.
- Bare metal has its own settings template, `deploy/systemd/backend.env.example`. Copying `backend/.env.example` as the runbook used to say overrode the unit's production settings and crash-looped the service.
- The host-network override is turned on with `COMPOSE_FILE` in `deploy/.env`; with `-f` flags only, a `docker compose run` recreated Postgres and Redis without the ports the backend needs. The runbook now covers installing Docker, getting the code, the Git mirror key, and the `SSL_ERROR_RX_RECORD_TOO_LONG` a browser shows when it tries HTTPS on the plain-HTTP port.
- No Prisma or npm update notices on start (`CHECKPOINT_DISABLE`, `NPM_CONFIG_UPDATE_NOTIFIER`); on bare metal Prisma's check also left a process behind.
- The Git mirror remembers an SSH remote's host key on the data volume (`BACKUP_GIT_KNOWN_HOSTS`), so recreating the container no longer trusts it anew.

### Fixed
- Aruba Central authentication: tokens now come from HPE GreenLake (Central-scoped API clients, or GreenLake-platform clients with a Workspace ID) instead of a request no Central endpoint accepted. The base URL is a New Central cluster picker; Classic `apigw-*` hosts are rejected with an explanation. The Customer ID field is gone.
- The device Add/Edit forms no longer drop the linked device credential when a device is cloud-managed. Central-managed AOS-CX switches need it for read-only local config backup and live state.
- The real-time connection no longer piles up duplicate sockets after a backend restart or network blip. One stale socket could leave the app thinking it was connected with no socket at all, so the Live tab reported "Real-time connection is not available". Reconnects also send the current login token.
- Aruba Central inventory: devices are read with the field names the live API actually uses. Before, every device came back offline with no serial, so cloud status was always "offline" and sync couldn't match devices. Switch platform is also taken from the firmware version.
- Cloud sync no longer clears a device's last-seen time when Central doesn't report one, and skips (rather than crashes on) an item without a serial.
- Cloud integration tests show the provider's own error (request, HTTP status, error code and message, suggested fixes) on the integration card, not just a toast.
- `GET /devices/groups` was unreachable (shadowed by `GET /devices/:deviceId`).
- The API-credential "Test" button reported success without contacting the device.
- Device serial numbers are optional; several devices without one can coexist.

Found on real equipment and clean installs (2026-10-20):
- AOS-S over SSH timed out after login: the CLI draws a VT100 screen, with its prompt and command echo between cursor moves and no newline. Commands now run on a 2930F (WC.16.11).
- A config read that returns only a CLI error (an AOS-S operator login's `show running-config`) was stored as a successful backup. It now fails, and says the account needs manager rights.
- The firmware version read over SSH could be the Boot ROM's.
- Settings → API Credentials: the test dialog said "Connection Successful" for every test that ran, pass or fail.
- Cloud integrations were visible only to the admin who added them; every admin now sees and manages all of them.
- A user created with the CLI using a `+tag` (or dotted Gmail) address could never sign in; email addresses are now only trimmed and lowercased everywhere.
- Failed device logins say the device rejected the username or password, and keep the switch's own reply.
- A connection test on a cloud-only AP asked for credentials no AP can use; it now shows the cloud's view.
- Discovery: importing a host with no known serial stored its MAC as the serial (a later cloud sync then added a duplicate); routed hosts without a MAC are matched to cloud inventory by IP.
- `POST /devices` without a model returned a 500.
- A cloud-managed device its cloud reports offline, but whose address answers ping, showed `online`; it is now `warning`, with the reason on hover. A cloud can keep an offline device's old IP after another device took it.

### Removed
- Demo and mock data (fake devices, simulated WebSocket events, random dashboard series), placeholder pages, and the non-functional forgot-password flow.
