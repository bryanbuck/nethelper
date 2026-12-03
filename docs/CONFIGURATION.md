# Configuration reference

Most of NetHelper is configured in the app:

- **Cloud integrations**: Settings → Cloud Integrations
- **Device credentials**: Settings → Credentials
- **Backup schedules**: Config Backups → Schedules
- **The Git mirror**: Settings, admin only
- **Users**: the Users page

The backend's environment covers only what has to be known at startup: secrets, connections, and limits.

Where environment settings live:

- **Docker Compose**: `deploy/.env`, passed through `deploy/docker-compose.yml`. Compose sets the connection settings itself.
- **Bare metal**: `/etc/nethelper/backend.env`. Start from `backend/.env.example`; the systemd unit sets the paths and bind address.
- **Development**: `backend/.env` and `frontend/.env`.

`backend/src/config/env.js` validates the environment at startup. A missing required value always stops the server. A weak or placeholder secret stops it in production and prints a warning in development.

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
| `RATE_LIMIT_MAX_REQUESTS` | `1000` | Requests per window across `/api`, counted per signed-in user (per client IP for requests without a valid token). It catches a runaway client, not attackers (failed logins have their own limit below): one person's busiest 15 minutes measured about 150 requests, and every tab a user has open counts toward the same total. A limited request gets a JSON 429 with `Retry-After`. |
| `AUTH_RATE_LIMIT_MAX` | `10` | **Failed** login, refresh, and change-password attempts per IP per window. |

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
| `PING_MONITOR_ADAPTIVE` | `true` | When a sweep would not finish inside its interval (many devices stopped answering at once, or many never answer), it loosens its own rules for the devices still to ping: two attempts instead of three, then one attempt with a 1 s timeout, then more devices at once. The offline rule does not change (still `PING_MONITOR_FAILURE_THRESHOLD` missed sweeps), and the next sweep starts from the normal rules again. `false` keeps the rules fixed and lets sweeps run long. See [Ping monitor capacity](OPERATIONS.md#ping-monitor-capacity). |
| `PING_MONITOR_MAX_CONCURRENCY` | twice the batch size | The most devices pinged at once on the loosest rules. One `ping` process each. |
| `DISCOVERY_SCAN_TIMEOUT` | `300000` | Milliseconds allowed per nmap run. |
| `SSH_PORT` | `22` | SSH CLI transport (AOS-S, Junos fallback, Cisco IOS/IOS-XE). |
| `NETCONF_PORT` | `830` | Junos NETCONF. |
| `SSH_CONNECT_TIMEOUT` | `15000` | Milliseconds; SSH and NETCONF. |
| `SSH_COMMAND_TIMEOUT` | `45000` | Milliseconds; SSH and NETCONF. |
| `CX_REST_TIMEOUT` | `30000` | Milliseconds an AOS-CX REST request may take before it fails (login and logout at most 15000). |
| `DEVICE_SESSION_LIMIT` | `2` | Short-lived sessions (AOS-CX REST, NETCONF, SSH) NetHelper holds on one device at the same time, across config backups, topology, port clients and polls (1–16). A further read waits its turn, so a switch with few login slots is not filled by NetHelper alone. The live monitor's standing session is not counted. |
| `DEVICE_SESSION_MAX_WAIT_MS` | `120000` | Milliseconds a read waits for one of those slots before it goes ahead anyway (and logs a warning), so one session that never returns can't block every later read of that device. |
| `DEVICE_API_STATUS_MIN_INTERVAL_MS` | `60000` | Every direct session (poll, backup, topology, port read) stores its outcome as the device's API status, so the Devices column shows when the API was last used, not only last tested. At most one write per device per this many milliseconds; a change between success and failure is written at once. |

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

The same daily cleanup marks a backup, automation run or discovery scan that is still "running" a day after it began as failed: it belonged to a process that stopped mid-run.

### System Status page

| Variable | Default | Notes |
|---|---|---|
| `SYSTEM_SAMPLE_INTERVAL_MS` | `5000` | Milliseconds between samples of process, request, socket and queue stats (minimum 1000). The last hour is kept in memory and lost on restart. Database, Redis, disk and usage figures are read at most once a minute, and only while an admin has the page open. |
| `SLOW_QUERY_MS` | `500` | A database query that takes at least this many milliseconds counts as slow. The PostgreSQL card on System Status shows how many there were in the last hour and day and the slowest ones (the statement only, never its values); the log gets at most one line a minute. Kept in memory, lost on restart. |
| `HEALTH_WATCH_ENABLED` | `true` | Once a minute NetHelper checks itself and raises alerts: scheduled work that keeps running longer than its interval or has stopped, low disk space where it writes backups and logs, a backend too busy to answer promptly, a database near its connection limit, and devices left unmonitored at `LIVE_MAX_CONNECTIONS`. The rules are listed (and can be turned off one by one) under **Settings → Alerts**. `false` turns all of these checks off. See [NetHelper's own alerts](OPERATIONS.md#nethelpers-own-alerts). |
| `UPDATE_CHECK_ENABLED` | `true` | Once a day (and a minute after start) NetHelper reads this project's public release list on GitHub: one anonymous request to `api.github.com`, with nothing about your install in it. When a newer version is out, admins see it on the System Status page and on the version at the right of the status bar, with the command to run on the host. NetHelper never updates itself. A pre-release is offered only to an install that runs a pre-release. `false` turns the check off; a host without internet access just shows that it couldn't check. |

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
| `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (`nethelper@localhost`) | Email for alert notification channels, set in the environment instead of in the app. Usually not needed: an admin can set up the mail server under **Settings → Notifications → Email server**, applied without a restart. When `SMTP_HOST` is set it takes precedence and that card is read-only. Only `SMTP_HOST` is required: leave `SMTP_USER`/`SMTP_PASS` empty for a relay that accepts mail without a login. `SMTP_SECURE=true` for TLS from the first byte (port 465, the default there); otherwise STARTTLS is used when the server offers it. With no `SMTP_FROM`, mail is sent from `SMTP_USER` when it is an address. Read once at startup. Docker Compose passes these from `deploy/.env`. Webhook channels need none of this. |
| `APP_BASE_URL` | The web UI's public address (e.g. `https://nethelper.example.com`), used for the link in notifications (alert channels and automation notification steps' `{{link}}`). Defaults to the first `CORS_ORIGINS` entry, then `FRONTEND_URL`; with none, notifications carry no link. |
| `ARUBA_CENTRAL_BASE_URL`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_WORKSPACE_ID` | **Legacy.** When no cloud integration exists and the first two are set, a single Central integration is built from these (a New Central cluster URL and a GreenLake API client; `_WORKSPACE_ID` only for a GreenLake-platform client). `_CUSTOMER_ID` is no longer used. Prefer Settings → Cloud Integrations. |

### Scripts and containers only

| Variable | Used by |
|---|---|
| `RUN_MIGRATIONS` | Docker entrypoint. Default `true`; `false` skips `prisma migrate deploy` on start. |
| `NETHELPER_ADMIN_PASSWORD` | `npm run user:manage -- create-admin`, and the first admin that `deploy/install.sh` or `nethelper-admin users create-admin` creates (read from your shell's environment). If unset, a password is generated and printed once. |
| `OLD_ENCRYPTION_KEY` | `npm run key:rotate` and `nethelper-admin rotate-key`. |

## Docker Compose (`deploy/.env`)

| Variable | Default | Notes |
|---|---|---|
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ENCRYPTION_KEY` | *(required)* | Compose refuses to start if any is empty. `install.sh` generates any that are empty. |
| `POSTGRES_DB`, `POSTGRES_USER` | `nethelper` | |
| `NETHELPER_VERSION` | *(unset)* | Pins the image tag and the version shown in the UI. Unset, it follows the tree: `docker-compose.yml`'s default is the tree's `VERSION`. |
| `NETHELPER_REGISTRY` | `ghcr.io/bryanbuck` | Where the release images are pulled from. Local builds get the same name. |
| `COMPOSE_FILE` | *(unset)* | Compose's own variable: set to include `docker-compose.host-network.yml` for L2 discovery (`install.sh --host-network` does it). |
| `HTTP_BIND`, `HTTP_PORT` | `0.0.0.0`, `8080` | Where the UI is published. |
| `TRUST_PROXY` | `1` | `2` behind an extra TLS proxy. |
| `CORS_ORIGINS`, `LOG_LEVEL`, `PING_MONITOR_ENABLED` | | Passed through to the backend. |

## Frontend

The SPA is configured at build time, and the defaults suit every supported deployment: it calls the API and WebSocket on its own origin.

| Variable | Default | Notes |
|---|---|---|
| `VITE_API_URL` | `/api/v1` | Only change it if the API is on a different origin (then set `CORS_ORIGINS`). |
| `VITE_WS_URL` | page origin | |
| `VITE_APP_VERSION` | `package.json` version | Set it in the build environment to override. |
| `VITE_DEBUG_LOGGING` | `false` | Verbose browser console logging in a production build. |
| `DEV_PROXY_TARGET`, `DEV_ALLOWED_HOSTS` | | Vite dev server only (`frontend/.env`). They never reach the bundle. |
