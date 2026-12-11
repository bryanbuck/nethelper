# Configuration reference

Most of NetHelper is configured in the app, under **Settings**:

- **API Credentials** tab: cloud integrations and device credentials
- **MCP Access** tab: API tokens for AI assistants that read NetHelper over MCP ([`MCP.md`](MCP.md))
- **Alerts**, **Notifications** (email server and channels), **Git Mirror** (config backups to a Git repository), **App Backup**, **Data collection** (Port Identity) tabs
- Backup schedules are under **Config Backups → Schedules**; users on the **Users** page

The environment covers only what has to be known at startup: secrets, connections, and limits. Where it lives:

- **Docker Compose**: `deploy/.env`. Compose builds the connection settings itself and passes only the variables listed under [Docker Compose](#docker-compose-deployenv) to the backend; anything else in `deploy/.env` is ignored. To set another backend variable, see [Setting other variables in Docker](#setting-other-variables-in-docker).
- **Bare metal**: `/etc/nethelper/backend.env`. Start from `deploy/systemd/backend.env.example` (or `nethelper-admin init-env`), never `backend/.env.example`, which is for development. The systemd unit sets the paths and bind address.
- **Development**: `backend/.env` and `frontend/.env`.

`backend/src/config/env.js` validates these at startup: a missing required value or a value it can't use (a word where a number goes, a number out of range, an unknown log area) always stops the server with a message naming the variable, and a weak or placeholder secret stops it in production (a warning in development).

## Backend

### Required

| Variable | Notes |
|---|---|
| `DATABASE_URL` | `postgresql://user:password@host:5432/db?schema=public`. Use a URL-safe (hex) password. The backend keeps a pool of database connections: by default twice the host's CPU cores plus one. Append `&connection_limit=20` to set it yourself (keep it well under PostgreSQL's `max_connections`; the **Database near connection limit** alert watches the total), and `&pool_timeout=20` to change how many seconds a query waits for a free connection (default 10). |
| `JWT_SECRET` | Signs access tokens. At least 32 characters. |
| `JWT_REFRESH_SECRET` | Signs refresh tokens. At least 32 characters, and different from `JWT_SECRET`. |
| `ENCRYPTION_KEY` | Encrypts stored secrets: device, cloud and Git credentials, notification webhooks, the app backup passphrase and SFTP login, automation HTTP headers. At least 32 characters. **Back it up separately from the database**: without it the stored credentials can't be decrypted. To change it, see [Rotating the encryption key](OPERATIONS.md#rotating-the-encryption-key). |

Generate secrets with `openssl rand -hex 32`.

### Server

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `production` for any real install. It enforces strong secrets, hides 5xx details, and logs JSON. |
| `PORT` | `3000` | |
| `BIND_ADDRESS` | `0.0.0.0` | `127.0.0.1` when nginx runs on the same host. |
| `API_PREFIX` | `/api/v1` | The SPA and nginx assume the default. |
| `TRUST_PROXY` | *(off)* | Number of proxy hops in front of the backend, `true`, or an Express value like `loopback`. Set it behind nginx so rate limits and logs see real client IPs. |
| `CORS_ORIGINS` | *(empty)* | Comma-separated browser origins allowed to call the API. Not needed when nginx serves the UI on the same origin. Development also allows localhost, private-LAN, and `.local` origins. |
| `FRONTEND_URL` | *(empty)* | Legacy; treated as one more allowed origin. |
| `BODY_LIMIT` | `2mb` | Maximum request body. |

### Redis

| Variable | Default |
|---|---|
| `REDIS_HOST` | `localhost` |
| `REDIS_PORT` | `6379` |
| `REDIS_PASSWORD` | *(none)* |

### Sessions and rate limits

| Variable | Default | Notes |
|---|---|---|
| `JWT_EXPIRES_IN` | `1h` | Access token lifetime. |
| `JWT_REFRESH_EXPIRES_IN` | `7d` | Refresh token lifetime. Logout and password changes revoke it earlier. |
| `RATE_LIMIT_WINDOW` | `15` | Minutes. |
| `RATE_LIMIT_MAX_REQUESTS` | `1000` | Requests per window across `/api`, per signed-in user (per client IP without a valid token); all of a user's tabs share it. Catches a runaway client; failed logins have their own limit below. Over it: a JSON 429 with `Retry-After`. |
| `AUTH_RATE_LIMIT_MAX` | `10` | **Failed** login, refresh, and change-password attempts per IP per window. Also failed sign-ins on the MCP and metrics endpoints. |
| `MCP_ENABLED` | `true` | The MCP server at `/mcp` for AI assistants ([MCP.md](MCP.md)). It answers only requests with an API token; `false` turns it off. |
| `MCP_RATE_LIMIT_MAX` | `120` | MCP requests per minute per API token. Over it: a 429 with a JSON-RPC error and `Retry-After`. |
| `METRICS_ENABLED` | `true` | The metrics endpoints for monitoring tools (`/metrics`, `/metrics/inventory`, `/metrics/check`; [METRICS.md](METRICS.md)). They also need an admin to turn metrics export on under **Settings → Monitoring** (off on a new install), and answer only API tokens with the `metrics` class. `false` turns them off whatever the setting says. |
| `METRICS_RATE_LIMIT_MAX` | `30` | Scrapes and inventory reads per minute per API token. Over it: a JSON 429 with `Retry-After`. |
| `METRICS_CHECK_RATE_LIMIT_MAX` | `600` | Nagios checks (`/metrics/check`) per minute per API token; higher because Nagios runs one per device. |
| `METRICS_CACHE_SECONDS` | `15` | How long a built scrape is reused for the same access (0–300; 0 builds every scrape). Keeps an eager scraper off the database. |

### Logging

| Variable | Default | Notes |
|---|---|---|
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, `http`, `verbose`, `debug`, or `silly`. `info` is run summaries, state changes and problems; `http` adds every API request; `debug` adds routine work (each ping sweep, device session, cloud request). |
| `LOG_FILES` | `false` | Logs go to stdout, where journald or Docker keeps and rotates them. `true` also writes files to `LOG_DIR`, for a log shipper that reads files. |
| `LOG_DIR` | `logs` | With `LOG_FILES=true`: holds `error.log`, `combined.log`, and `services-*.log`. Each rotates at 10 MB, keeping 5. The bare-metal unit sets `/var/log/nethelper` (create it, owned by `nethelper`). |
| `SERVICE_LOG_LEVELS` | *(empty)* | Per-area levels, e.g. `ARUBA_CENTRAL:debug,AUTH:warn`. |
| `DEBUG_SERVICES` | *(all)* | Comma-separated areas to log. |

Production writes JSON logs to stdout. Values under secret-looking keys (password, token, secret, apiKey, ...) are masked.

### Monitoring, discovery, device access

| Variable | Default | Notes |
|---|---|---|
| `PING_MONITOR_ENABLED` | `true` | ICMP status checks for directly managed devices. |
| `PING_MONITOR_INTERVAL` | `60000` | Milliseconds between sweeps. |
| `PING_MONITOR_TIMEOUT` | `2` | Seconds to wait for each ping reply. A device that misses one is pinged up to twice more in the same sweep; a device already offline is pinged once. |
| `PING_MONITOR_BATCH_SIZE` | `20` | Devices pinged at the same time. |
| `PING_MONITOR_FAILURE_THRESHOLD` | `3` | Consecutive failures before a device is marked offline. |
| `PING_MONITOR_ADAPTIVE` | `true` | A sweep that would overrun its interval loosens its own retry rules for the devices left; the offline rule never changes. `false` keeps the rules fixed and lets sweeps run long. See [Ping monitor capacity](OPERATIONS.md#ping-monitor-capacity). |
| `PING_MONITOR_MAX_CONCURRENCY` | twice the batch size | The most devices pinged at once on the loosest rules. One `ping` process each. |
| `SYSTEM_HISTORY_RETENTION_DAYS` | `90` | Days the hourly totals behind System Status's trends are kept (1 to 400): cloud API calls per integration and recurring job runs per job, about 24 rows each per day. Deleted daily by the housekeeping. |
| `PING_HISTORY_RETENTION_DAYS` | `90` | Days the hourly ping history is kept (1 to 400): one row per device per hour with response time, loss and how many checks left the device offline. The device page's History tab and monthly availability read it. Deleted daily by the housekeeping. |
| `STATUS_HISTORY_ENABLED` | `true` | `false` stops recording the daily device status history. Reports still open, without availability for the time since; what is already recorded is kept until its retention ends. |
| `STATUS_HISTORY_RETENTION_DAYS` | `400` | Days the daily device status history is kept (31 to 800): one row per device per day with the time online, in warning, offline and in maintenance, and its outages. Reports and the device page's availability read it; 400 days cover a 12-month report. When recording first starts, up to `DEVICE_EVENT_RETENTION_DAYS` before it are estimated from logged status changes. Deleted daily by the housekeeping. |
| `DISCOVERY_SCAN_TIMEOUT` | `300000` | Milliseconds allowed per nmap run. |
| `HOST_NETWORK` | `true` | Whether the backend sees the server's own network interfaces. `deploy/docker-compose.yml` sets `false` (the bridge network: Discovery doesn't auto-detect subnets, so a scan must name them) and the host-network override `true`. Describes the network rather than switching anything: change the Compose network, not this. See [Network access and discovery](INSTALL.md#network-access-and-discovery). |
| `SSH_PORT` | `22` | SSH CLI transport (AOS-S, Junos fallback, Cisco IOS/IOS-XE). |
| `NETCONF_PORT` | `830` | Junos NETCONF. |
| `SSH_CONNECT_TIMEOUT` | `15000` | Milliseconds; SSH and NETCONF. |
| `SSH_COMMAND_TIMEOUT` | `45000` | Milliseconds; SSH and NETCONF. |
| `CX_REST_TIMEOUT` | `30000` | Milliseconds an AOS-CX REST request may take before it fails (login and logout at most 15000). |
| `DEVICE_SESSION_LIMIT` | `2` | Short-lived sessions (AOS-CX REST, NETCONF, SSH) NetHelper holds on one device at once, across backups, topology, port clients and polls (1–16); further reads wait. The live monitor's standing session is not counted. |
| `DEVICE_SESSION_MAX_WAIT_MS` | `120000` | Milliseconds a read waits for a slot before going ahead anyway (with a warning in the log). |
| `DEVICE_API_STATUS_MIN_INTERVAL_MS` | `60000` | Every direct session updates the device's API status column; at most one write per device per this many milliseconds (a change between success and failure is written at once). |

### Live port/PoE state

| Variable | Default | Notes |
|---|---|---|
| `LIVE_MONITOR_ENABLED` | `true` | Always-on monitoring of devices with live monitoring turned on. The Live tab works either way. |
| `LIVE_STATE_POLL_INTERVAL` | `60000` | Milliseconds between state reads for platforms without push. |
| `LIVE_RESYNC_INTERVAL` | `600000` | Milliseconds between full re-reads of push devices. Also keeps the switch's REST session alive; keep it below the switch's session idle timeout (AOS-CX default 20 minutes). |
| `LIVE_SESSION_MAX_AGE` | `21600000` | Milliseconds before a device's session and stream are replaced. AOS-CX ends sessions after 480 minutes. |
| `LIVE_VIEW_POLL_INTERVAL` | `15000` | Milliseconds between counter samples while a Live tab is open (minimum 5000). |
| `LIVE_MAX_CONNECTIONS` | `200` | Devices watched at once per backend process. |
| `DEVICE_EVENT_RETENTION_DAYS` | `30` | Live-state events older than this are deleted daily. |

### Alerts and automations

| Variable | Default | Purpose |
|---|---|---|
| `ALERT_RETENTION_DAYS` | `90` | Resolved alerts older than this are deleted daily. |
| `EXECUTION_RETENTION_DAYS` | `90` | Finished automation runs (Run History) older than this are deleted daily. |
| `BACKUP_FAILED_RETENTION_DAYS` | `90` | Failed config backup entries (device and cloud scope) older than this are deleted daily. They have no file; successful backups follow their schedule's retention instead. |
| `DISCOVERY_SCAN_RETENTION_DAYS` | `90` | Discovery scans, and the hosts they found, older than this are deleted daily. The newest finished scan is always kept. |
| `AUDIT_TOOL_CALL_RETENTION_DAYS` | `90` | The audit rows of MCP tool calls (one per call, refused ones too) older than this are deleted daily. Rows for creating and revoking API tokens are kept. |

The same daily cleanup marks a backup, automation run or discovery scan that is still "running" a day after it began as failed: it belonged to a process that stopped mid-run.

Automation AI steps and the Ask panel take no environment variables: the model provider, its key, what it may read, who may ask and its limits are set in **Settings → AI** (admin), described in [AI_STEPS.md](AI_STEPS.md).

### System Status page

| Variable | Default | Notes |
|---|---|---|
| `SYSTEM_SAMPLE_INTERVAL_MS` | `5000` | Milliseconds between samples (minimum 1000). The last hour is kept in memory. Database, Redis and disk figures are read at most once a minute, only while an admin has the page open. |
| `SLOW_QUERY_MS` | `500` | A query at least this slow is counted on System Status (statement text only, never values) and logged at most once a minute. |
| `HEALTH_WATCH_ENABLED` | `true` | NetHelper's alerts about itself (overrunning or stalled jobs, low disk, a busy event loop, database connections, live-monitor capacity), checked once a minute. Each rule can be turned off under **Settings → Alerts**; `false` turns them all off. See [NetHelper's own alerts](OPERATIONS.md#nethelpers-own-alerts). |
| `UPDATE_CHECK_ENABLED` | `true` | Daily, one anonymous request to `api.github.com` for the public release list. Admins see a newer version on System Status and the status bar, with the command to run; NetHelper never updates itself. Pre-releases are offered only to an install running one. Without internet access it just shows that it couldn't check. |

### Cloud sync and status

| Variable | Default | Notes |
|---|---|---|
| `CLOUD_SYNC_ENABLED` | `true` | Scheduled full device sync from every active cloud integration. **Sync** on the Devices page works either way. |
| `CLOUD_SYNC_INTERVAL` | `3600000` | Milliseconds between scheduled syncs (1 hour; minimum 300000). Only failures reach the status bar. |
| `CLOUD_STATUS_ENABLED` | `true` | Status refresh between syncs: status, IP, firmware, connection and config state for devices sync already created. Never adds devices. |
| `CLOUD_STATUS_INTERVAL` | `300000` | Milliseconds between refreshes (5 minutes; minimum 60000). Mist: one API call per 1,000 devices; Central: one per 100. |
| `CLOUD_ALARMS_ENABLED` | `true` | Copy the alarms each cloud raises (Mist org alarms, Aruba Central alerts) into the Activity feed, read-only: nothing is acknowledged or cleared in the cloud. Alarm types that repeat what NetHelper records itself (device offline/online, restarts) are left out. Mist raises only the types enabled in its org alarm template. |
| `CLOUD_ALARM_INTERVAL` | `300000` | Milliseconds between alarm polls (5 minutes; minimum 60000). Mist: one search call per 1,000 alarms; Central: two calls (active alerts and recent alerts) per 100. |
| `CLOUD_ALARM_RETENTION_DAYS` | `30` | Cloud alarms raised longer ago than this are deleted daily; a Central alert still active is kept. |
| `CLOUD_STREAM_ENABLED` | `true` | Juniper Mist event stream: one outbound WebSocket per Mist org. A device starting or stopping reporting triggers the status refresh at once (at most every 30 s per org), and port link changes and restarts are recorded as device events. Needs outbound HTTPS to `api-ws.<region>.mist.com`. |

### Network Map (topology)

| Variable | Default | Notes |
|---|---|---|
| `TOPOLOGY_ENABLED` | `true` | Scheduled LLDP/CDP neighbor collection. "Refresh topology" on the map works either way. |
| `TOPOLOGY_INTERVAL` | `21600000` | Milliseconds between scheduled collections (6 hours; minimum 300000). |
| `TOPOLOGY_CONCURRENCY` | `4` | Devices read at once. Each holds one session on its device while it is read. |
| `TOPOLOGY_CHANGE_RETENTION_DAYS` | `90` | Link changes older than this, and links not seen for this long, are deleted after each collection. |

### Port Identity (wired clients on switch ports)

On/off and the interval are also in the app: **Settings → Data collection** (admins). Once saved there, the saved values apply and `PORT_CLIENT_INTERVAL` is only the default of a new install. `PORT_CLIENTS_ENABLED=false` always wins: collection stays off and the page says it was turned off on the server.

| Variable | Default | Notes |
|---|---|---|
| `PORT_CLIENTS_ENABLED` | `true` | Reads of switch MAC/ARP tables (AOS-CX REST, Junos NETCONF, AOS-S and Cisco IOS over SSH) and the clouds' wired-client lists, shown on the device page's **Ports** tab. `false` is a hard off that Settings can't override. Port notes work either way. |
| `PORT_CLIENT_INTERVAL` | `1800000` | Milliseconds between scheduled reads (30 minutes; minimum 300000) until an interval is saved in Settings. A sighting is shown as stale once the last good read is older than twice the interval. Every read signs in to each directly read switch once, which shows in the switch's own logs. |
| `PORT_CLIENT_CONCURRENCY` | `4` | Switches read at once (1–32). Each switch holds one session (REST, NETCONF or SSH) while it is read. |
| `PORT_CLIENT_MISS_LIMIT` | `2` | Reads in a row that leave out a client on a port that is still up before it shows as unconfirmed; twice this and it is gone (1–10). A link-down or a move ends it at once. |
| `PORT_CLIENT_RETENTION_DAYS` | `30` | Gone sightings older than this are deleted, except each port's newest one. |

### Service checks

Checks themselves are added on the **Checks** page or a watched device's Overview (operators and admins).

| Variable | Default | Notes |
|---|---|---|
| `CHECKS_ENABLED` | `true` | `false` stops running checks; they stay listed with their last result. |
| `CHECK_SWEEP_INTERVAL` | `15000` | Milliseconds between looks for checks that are due (5000–60000). Each check runs on its own interval (30 s to 1 h). |
| `CHECK_CONCURRENCY` | `10` | Checks run at once (1–64). A check waits up to its timeout (at most 30 s). |
| `CHECK_EVENT_RETENTION_DAYS` | `90` | Status changes and hourly results (the latency chart) older than this are deleted daily; each check keeps its current state. |

### Config backups

| Variable | Default | Notes |
|---|---|---|
| `BACKUP_STORAGE_PATH` | `backend/storage/config-backups` | Flat config files (authoritative). Docker: `/data/config-backups`. Bare metal: `/var/lib/nethelper/config-backups`. |
| `BACKUP_GIT_REPO_PATH` | `backend/storage/config-repo` | Default Git mirror repository, used when the in-app setting is blank. |
| `BACKUP_GIT_TIMEOUT_MS` | `60000` | Per git command. |
| `BACKUP_GIT_KNOWN_HOSTS` | `git-known_hosts` next to `BACKUP_GIT_REPO_PATH` | Where the Git mirror's ssh remembers an SSH remote's host key (accepted on first use; pre-fill it to pin the key). `~/.ssh/known_hosts` is still read. Docker: `/data/git-known_hosts`. |
| `APP_BACKUP_PATH` | `backend/storage/app-backups` | Application backups (Settings → App Backup). Docker: `/data/app-backups`. Bare metal: `/var/lib/nethelper/app-backups`. Prefer another disk or a mounted share; see [`OPERATIONS.md`](OPERATIONS.md#backup-and-restore). Needs `pg_dump` (`postgresql-client`, the server's major version or newer) and `tar`. |
| `APP_BACKUP_TIMEOUT_MS` | `1800000` | Limit for `pg_dump` in one application backup. |

### Optional integrations

| Variable | Notes |
|---|---|
| `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (`nethelper@localhost`) | Usually not needed: set the mail server under **Settings → Notifications → Email server** instead. When `SMTP_HOST` is set it wins and that card is read-only. Leave `SMTP_USER`/`SMTP_PASS` empty for a relay without login; `SMTP_SECURE=true` for TLS from the first byte (port 465), else STARTTLS when offered. Without `SMTP_FROM`, mail comes from `SMTP_USER` when it is an address. Read at startup. |
| `APP_BASE_URL` | The web UI's public address (e.g. `https://nethelper.example.com`), used for the link in notifications (alert channels and automation notification steps' `{{link}}`). Defaults to the first `CORS_ORIGINS` entry, then `FRONTEND_URL`; with none, notifications carry no link. |
| `ARUBA_CENTRAL_BASE_URL`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_WORKSPACE_ID` | **Legacy.** When no cloud integration exists and the first two are set, a single Central integration is built from these (a New Central cluster URL and a GreenLake API client; `_WORKSPACE_ID` only for a GreenLake-platform client). `_CUSTOMER_ID` is no longer used. Prefer Settings → API Credentials → Cloud Integrations. |

### Scripts and containers only

| Variable | Used by |
|---|---|
| `RUN_MIGRATIONS` | Docker entrypoint. Default `true`; `false` skips `prisma migrate deploy` on start. |
| `NETHELPER_ADMIN_PASSWORD` | `npm run user:manage -- create-admin`, and the first admin that `deploy/install.sh` or `nethelper-admin users create-admin` creates (read from your shell's environment). If unset, a password is generated and printed once. |
| `OLD_ENCRYPTION_KEY` | `npm run key:rotate` and `nethelper-admin rotate-key`. |
| `NETHELPER_BACKUP_PASSPHRASE` | `npm run app:restore` and `nethelper-admin restore`: the passphrase of an encrypted archive (else a prompt). |
| `NETHELPER_RELEASE_API`, `NETHELPER_RELEASES_API`, `NETHELPER_RELEASE_BASE` | `install.sh --upgrade` and `nethelper-admin upgrade`: where the latest-release answer, the release list (read by a pre-release install) and the downloads come from. Point them at a mirror for a host without GitHub access. |
| `NETHELPER_HOME`, `NETHELPER_ENV`, `NETHELPER_USER`, `NETHELPER_HEALTH_TIMEOUT` | `nethelper-admin`: the code tree (`/opt/nethelper`), the settings file (`/etc/nethelper/backend.env`), the service user (`nethelper`), and seconds to wait for health after an upgrade (180). |
| `APP_BACKUP_CLI_LOG_LEVEL` | `npm run app:backup`: its log level (`error`). |

## Docker Compose (`deploy/.env`)

| Variable | Default | Notes |
|---|---|---|
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ENCRYPTION_KEY` | *(required)* | Compose refuses to start if any is empty. `install.sh` generates any that are empty. |
| `POSTGRES_DB`, `POSTGRES_USER` | `nethelper` | |
| `NETHELPER_VERSION` | *(unset)* | Pins the image tag. Leave it unset: the default follows the tree's `VERSION`, and `install.sh --upgrade` refuses to run while it is set. |
| `NETHELPER_REGISTRY` | `ghcr.io/bryanbuck` | Where the release images are pulled from. Local builds get the same name. |
| `COMPOSE_FILE` | *(unset)* | Compose's own variable. `install.sh --host-network` sets it to include `docker-compose.host-network.yml` for L2 discovery. While it is set, Compose no longer loads `docker-compose.override.yml` by itself: list that file in it too. |
| `HTTP_BIND`, `HTTP_PORT` | `0.0.0.0`, `8080` | Where the UI is published. |
| `TRUST_PROXY` | `1` | `2` behind an extra TLS proxy. |
| `CORS_ORIGINS`, `LOG_LEVEL`, `PING_MONITOR_ENABLED`, `UPDATE_CHECK_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `APP_BASE_URL` | | Passed through to the backend. |

The image sets `NODE_ENV=production`, `LOG_FILES=false` and the data paths under `/data` (`BACKUP_STORAGE_PATH`, `BACKUP_GIT_REPO_PATH`, `APP_BACKUP_PATH`); Compose builds `DATABASE_URL` and the Redis settings.

### Setting other variables in Docker

Any other backend variable in this page (for example `PING_MONITOR_BATCH_SIZE`, `LIVE_MAX_CONNECTIONS`, `HEALTH_WATCH_ENABLED`, `RUN_MIGRATIONS`) goes in `deploy/docker-compose.override.yml`, next to `docker-compose.yml`:

```yaml
services:
  backend:
    environment:
      PING_MONITOR_BATCH_SIZE: "40"
      LIVE_MAX_CONNECTIONS: "300"
```

Then `docker compose up -d`. Upgrades carry this file over with `deploy/.env`. With `COMPOSE_FILE` set (host networking), add `:docker-compose.override.yml` to it. `DATABASE_URL` is built by Compose, so its pool options (`connection_limit`, `pool_timeout`) can't be added there; override the whole `DATABASE_URL` in the same file if you need them.

## Frontend

The SPA is configured at build time, and the defaults suit every supported deployment: it calls the API and WebSocket on its own origin.

| Variable | Default | Notes |
|---|---|---|
| `VITE_API_URL` | `/api/v1` | Only change it if the API is on a different origin (then set `CORS_ORIGINS`). |
| `VITE_WS_URL` | page origin | |
| `VITE_APP_VERSION` | `package.json` version | Set it in the build environment to override. |
| `VITE_DEBUG_LOGGING` | `false` | Verbose browser console logging in a production build. |
| `VITE_DEBUG_CATEGORIES` | *(all)* | Comma-separated console log categories while debug logging is on. |
| `DEV_PROXY_TARGET`, `DEV_ALLOWED_HOSTS` | | Vite dev server only (`frontend/.env`). They never reach the bundle. |
