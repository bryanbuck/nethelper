# Metrics for monitoring tools (Prometheus, Zabbix, Nagios)

NetHelper publishes what it knows about your network for monitoring tools to read:

| Endpoint | What | For |
|---|---|---|
| **`/metrics`** | Prometheus text format: device status, ping, cloud status, config backups, alerts, wired clients and cloud integration syncs, plus NetHelper's own health for admins | Prometheus, VictoriaMetrics, Grafana Alloy, Zabbix |
| **`/metrics/inventory`** | The device list as JSON: name, IP, vendor, platform, model, groups, site | Zabbix low-level discovery, other inventories |
| **`/metrics/check`** | NetHelper's verdict as a Nagios plugin result, for the fleet or one device | Nagios, Icinga, Naemon (with `check_nethelper`) |

The tool keeps the history and runs its own rules.

NetHelper keeps no long-term time series of its own, and doesn't poll interface counters or speak SNMP. A monitoring tool already does those well. NetHelper gives it what it can't easily get: the cloud's view of each device, whether its config is backed up and when it last changed, NetHelper's alert conditions and Port Identity's client counts, all labeled with names, sites and platforms from one inventory.

## Turn it on

Metrics export is **off until an admin turns it on**: **Settings → Monitoring → Metrics export**, switch on, Save. Until then every endpoint above answers `404` and no token can be given the Metrics class. Turning it off again makes the endpoints answer `404`; tokens that have the class keep it. The change is recorded in the audit log. `METRICS_ENABLED=false` on the server turns all of it off whatever the setting says.

## Create a token

1. **Settings → MCP Access → New token.** Name it after the tool ("Prometheus"), tick **Metrics** and nothing else, and pick device groups to limit it if you want. Any role can create one.
2. Copy the token. The dialog shows it once, with ready-made Prometheus, Zabbix and curl setups.

A token is used only for the metrics endpoints if it has the `metrics` class, and those endpoints accept nothing else. A token saved in a scraper's config can then reach no AI tools, and an assistant's token can't scrape. Tokens expire after at most a year, so set a reminder to replace yours (Settings shows the expiry).

What a token sees:
- **Devices**: every device in its device groups (all devices without groups). A scoped token's alert counts are only for its devices.
- **Cloud integrations**: name, provider and last sync, as every signed-in user sees them in Settings.
- **NetHelper's own health** (scheduled jobs, ping sweeps, queues, app backups, memory): only when the token's role is admin, like System Status. A token acts with the lower of its own role and its owner's current role.

Nothing is reported per network client, MAC address or switch port.

## Check it

```sh
curl -H "Authorization: Bearer nh_…" https://nethelper.example.com/metrics
```

`404` means an admin hasn't turned metrics export on (the reply says so), `401` that the token is missing, wrong or expired, `403` that it lacks the `metrics` class, and `429` that it made more than `METRICS_RATE_LIMIT_MAX` scrapes and inventory reads a minute (default 30; checks have their own `METRICS_CHECK_RATE_LIMIT_MAX`, default 600). A scrape is built at most every `METRICS_CACHE_SECONDS` (15) for the same access, so a scrape interval of 60 s is plenty. Settings: [CONFIGURATION.md](CONFIGURATION.md).

## Prometheus

```yaml
scrape_configs:
  - job_name: nethelper
    scrape_interval: 60s
    scheme: https
    metrics_path: /metrics
    authorization:
      credentials: nh_…          # or credentials_file: /etc/prometheus/nethelper.token
    static_configs:
      - targets: ['nethelper.example.com']
```

Grafana and Alertmanager then work from Prometheus as usual. Example alert rules:

```yaml
groups:
  - name: nethelper
    rules:
      - alert: DeviceOffline
        expr: (nethelper_device_status{status="offline"} == 1) * on(device_id) group_left(name, ip, location) nethelper_device_info
        for: 5m
      - alert: ConfigBackupStale            # network gear not backed up for two days
        expr: time() - nethelper_device_config_backup_last_success_timestamp_seconds > 2 * 86400
      - alert: CloudSyncFailing
        expr: nethelper_cloud_integration_sync_ok == 0
        for: 2h
      - alert: NetHelperScrapeIncomplete    # a section failed to read
        expr: nethelper_metrics_section_ok == 0
        for: 10m
```

Device series carry only `device_id`. Join `nethelper_device_info` for the name, IP, vendor, platform, location and so on, so renaming a device doesn't break a series's history.

## Zabbix

Zabbix (4.2 and later) reads the format through preprocessing:

1. **A master item** on a host for NetHelper. Type **HTTP agent**, URL `https://nethelper.example.com/metrics`, header `Authorization` = `Bearer nh_…`, type of information **Text**, update interval `1m`, history `0` (store nothing; the dependent items keep the values).
2. **Dependent items** with **Prometheus pattern** preprocessing, e.g. `nethelper_cloud_integration_sync_ok{integration_id="…"}`, or `nethelper_alerts{severity="critical",status="open"}` with the **sum** function.
3. **Discovery of devices**: a dependent discovery rule with **Prometheus to JSON** preprocessing on `nethelper_device_info`. Map the LLD macros `{#DEVICE_ID}` → `$.labels.device_id`, `{#NAME}` → `$.labels.name`, `{#IP}` → `$.labels.ip` and `{#VENDOR}` → `$.labels.vendor`. Then add item prototypes such as `nethelper_device_status{device_id="{#DEVICE_ID}",status="offline"}` and `nethelper_device_config_backup_last_success_timestamp_seconds{device_id="{#DEVICE_ID}"}`, with triggers on them.

Zabbix keeps polling the switches' interface counters over SNMP itself. NetHelper adds the cloud, backup, alert and client data next to them.

### Hosts from NetHelper's inventory

`/metrics/inventory` lists every device the token may see, so Zabbix can discover hosts from NetHelper instead of you entering them twice. NetHelper only answers; it stores no Zabbix credential and never writes to Zabbix.

1. **An HTTP agent item or discovery rule** with URL `https://nethelper.example.com/metrics/inventory?class=network` (leave out `class` for watched devices too), header `Authorization` = `Bearer nh_…`, update interval `1h`.
2. **LLD macros** from each entry, e.g. `{#ID}` → `$.id`, `{#NAME}` → `$.name`, `{#IP}` → `$.ip`, `{#VENDOR}` → `$.vendor`, `{#PLATFORM}` → `$.platform`, `{#MODEL}` → `$.model`, `{#SITE}` → `$.location`, `{#GROUP}` → `$.group`.
3. **A filter** `{#IP}` matches `.+`, so devices without an address don't become hosts.
4. Where your Zabbix version creates hosts from discovery (host prototypes), name them `{#NAME}`, give them an interface on `{#IP}`, a group from `{#SITE}` or `{#GROUP}`, and link templates per platform with overrides on `{#PLATFORM}` (`aos-cx`, `aos-s`, `junos`, `ios-xe`, …). Check your version's manual for host prototypes and overrides.

Each entry:

```json
{
  "id": "3f2a…", "name": "core-sw1", "ip": "10.0.0.2", "class": "network", "type": "switch", "category": "",
  "vendor": "aruba", "platform": "aos-cx", "model": "6300M", "serial": "SG12AB3456", "mac": "aa:bb:cc:00:11:22",
  "firmware": "FL.10.13", "location": "HQ", "managementMode": "cloud", "cloud": "aruba_central", "cloudName": "Prod Central",
  "groups": ["Access", "Core"], "group": "Access", "status": "online", "pingEnabled": true
}
```

A value NetHelper doesn't have is `""` (a Zabbix macro takes a string). `location` is the cloud site for a cloud-managed device, else what you entered. `group` is the first of `groups` by name. `status` is the displayed status (online, warning, offline, or unknown when nothing has observed the device). Nothing per client or port, no credentials, no configs. The list is cached like a scrape (`METRICS_CACHE_SECONDS`).

## Nagios and Icinga

`/metrics/check` answers one line in the plugin format, and `deploy/monitoring/check_nethelper` (in the release tarball; needs `curl`) turns it into the exit code Nagios, Icinga and Naemon read:

```sh
install -m 0755 check_nethelper /usr/local/lib/nagios/plugins/
printf '%s' 'nh_…' > /etc/nagios/nethelper.token && chmod 0640 /etc/nagios/nethelper.token   # readable by the nagios user only

check_nethelper -H https://nethelper.example.com -T /etc/nagios/nethelper.token              # the fleet
check_nethelper -H https://nethelper.example.com -T /etc/nagios/nethelper.token -d core-sw1  # one device
```

```
NETHELPER CRITICAL - core-sw1 (10.0.0.2) is offline; 1 open alert: core-sw1 is not answering ping | open_alerts=1;;;0
```

- **One device** (use `-d` with a name, IP, serial, MAC or id) returns OK when online or in maintenance, WARNING when ping and the cloud disagree or a deciding check is degraded, and CRITICAL when offline. A deciding service check takes precedence over ping. Only cloud-managed devices use cloud status. A direct device without a deciding check result returns UNKNOWN while ping is off or before its first ping result. An open, unacknowledged warning or critical alert can raise the verdict, even from UNKNOWN. Performance data includes `open_alerts` and, when available, `rtt` in seconds.
- **The fleet** (omit `-d`) returns CRITICAL while any critical alert is open and unacknowledged, WARNING for a warning one, else OK. Acknowledged and info alerts don't change it. Performance data includes device and alert counts. Devices with no status contribute only to the total device count.
- A device that doesn't exist or is outside the token's device groups is UNKNOWN, as are a wrong token, an unreachable NetHelper and metrics export being off (the message says which).

The token is read from a file (`-T`) or `NETHELPER_TOKEN` and handed to curl on standard input, never on the command line, where other users could read it. `-t` sets the timeout (10 s), `-k` accepts a self-signed certificate.

The thresholds are NetHelper's alert rules (Settings → Alerts): tune them there, and Nagios follows. Example Nagios definitions:

```
define command {
  command_name  check_nethelper_device
  command_line  $USER1$/check_nethelper -H https://nethelper.example.com -T /etc/nagios/nethelper.token -d '$HOSTADDRESS$'
}
define service {
  use                  generic-service
  host_name            core-sw1
  service_description  NetHelper
  check_command        check_nethelper_device
}
```

Without the plugin, any HTTP check works: `GET /metrics/check?device=core-sw1` with the `Authorization` header, and look for `NETHELPER OK`. `?format=json` returns `{ state, code, summary, perfdata, output }`.

## Links from NetHelper to your tools

**Settings → Monitoring → Device links** puts up to five "Open in" links on every device page, e.g. `https://zabbix.example.com/zabbix.php?action=search&search={{name}}` or a Grafana dashboard with `?var-ip={{ip}}`. Placeholders: `{{id}}`, `{{name}}`, `{{ip}}`, `{{serial}}`, `{{mac}}`, `{{model}}`, `{{location}}`, each URL-encoded. A device without the value a link needs shows it greyed out. Links must be `http://` or `https://` and open in a new tab. Admins set them; every user sees them.

## What's in it

Gauges unless marked counter. Timestamps are Unix seconds. A value NetHelper doesn't have is absent rather than 0.

**Devices** (label `device_id`)

| Metric | Meaning |
|---|---|
| `nethelper_device_info` | 1 per device; labels `name`, `ip`, `class` (network\|watched), `type`, `vendor`, `platform`, `management_mode` (cloud\|direct), `location` |
| `nethelper_device_status{status}` | The displayed status, as on the Devices page (ping first, then the cloud; `warning` when they disagree): 1 for the current one of online, warning, offline, maintenance, unknown (nothing has observed it: a direct device with ping off or not pinged yet) |
| `nethelper_device_ping_up` | 1 when it answers ping, 0 when not; absent when ping is off or hasn't settled |
| `nethelper_device_ping_rtt_seconds` | Last ping round-trip time, while it answers |
| `nethelper_device_ping_last_seen_timestamp_seconds` | Last ping reply |
| `nethelper_device_cloud_up` | 1 when its cloud reports it online; cloud-managed devices only |
| `nethelper_device_config_backup_last_success_timestamp_seconds` | Last successful config backup (network gear) |
| `nethelper_device_config_last_change_timestamp_seconds` | Newest backup that found a config change (network gear) |
| `nethelper_device_alerts_open` | Unresolved NetHelper alerts on it (open or acknowledged) |
| `nethelper_device_port_clients` | Wired clients Port Identity sees present now (switches) |

**Alerts and clouds**

| Metric | Meaning |
|---|---|
| `nethelper_alerts{rule,severity,status}` | Unresolved alerts (status open\|acknowledged); combinations with none are absent |
| `nethelper_cloud_integration_info{integration_id,name,provider}` | 1 per active cloud integration |
| `nethelper_cloud_integration_sync_ok{integration_id}` | Whether the last device sync succeeded |
| `nethelper_cloud_integration_last_sync_timestamp_seconds` / `…_last_sync_success_timestamp_seconds` | Last sync, last successful sync |
| `nethelper_cloud_integration_devices` | Devices the last successful sync listed |
| `nethelper_cloud_integration_last_status_check_timestamp_seconds` | Last status refresh |

**Service checks** (label `check_id`; a token limited to device groups sees only the checks on its devices, an unlimited one also the standalone checks)

| Metric | Meaning |
|---|---|
| `nethelper_check_info` | 1 per check; labels `device_id` (absent for a standalone check), `type`, `name` |
| `nethelper_check_up{check_id,device_id,type}` | 1 when its last status is up or degraded, 0 when down; absent while paused or not run yet |
| `nethelper_check_degraded` | 1 when degraded (slow, or not quite as expected) |
| `nethelper_check_latency_seconds` | How long its last passing run took |
| `nethelper_check_last_run_timestamp_seconds` | When it last ran |
| `nethelper_check_certificate_days_left` / `nethelper_check_certificate_expiry_timestamp_seconds` | TLS checks: the certificate it last saw |

**NetHelper's own health** (admin tokens only)

| Metric | Meaning |
|---|---|
| `nethelper_job_interval_seconds{job}`, `nethelper_job_last_run_timestamp_seconds`, `nethelper_job_last_run_duration_seconds`, `nethelper_job_last_run_ok`, `nethelper_job_running` | Each scheduled job (cloud sync, status refresh, alarms, topology, Port Identity, config backup schedules, ping sweep): its interval and last run |
| `nethelper_job_overruns_24h`, `nethelper_job_failures_24h`, `nethelper_job_skipped_total` (counter) | Runs over the interval or failed in the last day; runs skipped because the last one was still going |
| `nethelper_ping_monitor_enabled`, `nethelper_ping_sweep_interval_seconds`, `nethelper_ping_sweep_last_timestamp_seconds`, `nethelper_ping_sweep_last_duration_seconds`, `nethelper_ping_sweep_last_devices{result}`, `nethelper_ping_sweep_overruns_24h` | The ping monitor's last sweep (answered, missed, not pinged) |
| `nethelper_queue_jobs{queue,state}` | Background jobs waiting, active, delayed, failed |
| `nethelper_app_backup_last_run_ok`, `nethelper_app_backup_last_success_timestamp_seconds` | NetHelper's own application backup |
| `process_resident_memory_bytes`, `nodejs_heap_used_bytes`, `process_cpu_seconds_total` (counter), `process_start_time_seconds` | The backend process |

**The scrape itself**: `nethelper_info{version}`, `nethelper_metrics_section_ok{section}` (0 when a section failed or timed out and was left out; the rest still answer) and `nethelper_metrics_build_seconds`.

## Behind a proxy

Both shipped nginx configs forward `/metrics`, `/metrics/inventory` and `/metrics/check` to the backend. With your own proxy, forward those three `GET` paths with the `Authorization` header. `METRICS_ENABLED=false` turns them off on the server.
