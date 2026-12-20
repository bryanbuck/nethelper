# Metrics for monitoring tools (Prometheus, Zabbix)

NetHelper publishes what it knows about your network at **`/metrics`**, in the Prometheus text format: device status, ping, cloud status, config backups, alerts, wired clients and cloud integration syncs, plus NetHelper's own health for admins. Prometheus, VictoriaMetrics, Grafana Alloy and Zabbix can read it, keep the history and alert on it.

NetHelper keeps no long-term time series of its own, and doesn't poll interface counters or speak SNMP. A monitoring tool already does those well. NetHelper gives it what it can't easily get: the cloud's view of each device, whether its config is backed up and when it last changed, NetHelper's alert conditions and Port Identity's client counts, all labeled with names, sites and platforms from one inventory.

## Create a token

1. **Settings → MCP Access → New token.** Name it after the tool ("Prometheus"), tick **Metrics** and nothing else, and pick device groups to limit it if you want. Any role can create one.
2. Copy the token. The dialog shows it once, with ready-made Prometheus, Zabbix and curl setups.

A token is used only for `/metrics` if it has the `metrics` class, and `/metrics` accepts nothing else. A token saved in a scraper's config can then reach no AI tools, and an assistant's token can't scrape. Tokens expire after at most a year, so set a reminder to replace yours (Settings shows the expiry).

What a token sees:
- **Devices**: every device in its device groups (all devices without groups). A scoped token's alert counts are only for its devices.
- **Cloud integrations**: name, provider and last sync, as every signed-in user sees them in Settings.
- **NetHelper's own health** (scheduled jobs, ping sweeps, queues, app backups, memory): only when the token's role is admin, like System Status. A token acts with the lower of its own role and its owner's current role.

Nothing is reported per network client, MAC address or switch port.

## Check it

```sh
curl -H "Authorization: Bearer nh_…" https://nethelper.example.com/metrics
```

`401` means the token is missing, wrong or expired, `403` that it lacks the `metrics` class, and `429` that it scraped more than `METRICS_RATE_LIMIT_MAX` times a minute (default 30). A scrape is built at most every `METRICS_CACHE_SECONDS` (15) for the same access, so a scrape interval of 60 s is plenty. Settings: [CONFIGURATION.md](CONFIGURATION.md).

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

## What's in it

Gauges unless marked counter. Timestamps are Unix seconds. A value NetHelper doesn't have is absent rather than 0.

**Devices** (label `device_id`)

| Metric | Meaning |
|---|---|
| `nethelper_device_info` | 1 per device; labels `name`, `ip`, `class` (network\|watched), `type`, `vendor`, `platform`, `management_mode` (cloud\|direct), `location` |
| `nethelper_device_status{status}` | The displayed status, as on the Devices page (ping first, then the cloud; `warning` when they disagree): 1 for the current one of online, warning, offline, maintenance |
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

Both shipped nginx configs forward `/metrics` to the backend. With your own proxy, forward `GET /metrics` with the `Authorization` header. `METRICS_ENABLED=false` turns the endpoint off.
