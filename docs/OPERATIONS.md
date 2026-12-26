# Operating NetHelper

Running an installed NetHelper: backing it up and restoring it, upgrading, rotating the encryption key, managing users from the server, logs and health probes. Installing it is in [`INSTALL.md`](INSTALL.md); every setting is in [`CONFIGURATION.md`](CONFIGURATION.md).

Commands are given for both setups. **Docker Compose** commands run from the tree's `deploy` folder (`/opt/nethelper/deploy`); **bare metal** commands run as root.

---

## Backup and restore

What a full recovery needs:

1. **`ENCRYPTION_KEY`** (in `deploy/.env` or `/etc/nethelper/backend.env`). Every stored secret is encrypted with it (device, cloud and Git credentials, webhooks, the app backup passphrase and SFTP login, automation HTTP headers). A database backup without the key restores with unreadable secrets. Keep a copy somewhere other than the backups.
2. **PostgreSQL**: inventory, users, integrations, schedules, alerts, and backup metadata.
3. **Config backup files**: the flat files are authoritative for backup content.
4. **The Git mirror**, if enabled and not pushed to a remote. When it is pushed, the remote is the backup.

Redis only holds queues and caches; it doesn't need backing up.

### Application backups (built in)

**Settings → App Backup** (admins) takes items 2–4 in one archive, on a schedule (default daily at 02:00, newest 14 kept) or with **Run now**: a `pg_dump` of the database, the config-backup files, optionally the Git mirror, and a manifest with checksums and versions. Alerts: **Application backup failed**, and **Application backup overdue** when two scheduled runs have passed without a success.

- **Where**: `APP_BACKUP_PATH`, `/data/app-backups` in Docker and `/var/lib/nethelper/app-backups` on bare metal. Archives are mode 0600, with a `.json` summary next to each. That location is on the same disk as what it backs up: copy the archives off the host (download them from the page, or sync the directory), or point `APP_BACKUP_PATH` at another disk or a mounted network share. In Docker, mount it in `deploy/docker-compose.override.yml`:

  ```yaml
  services:
    backend:
      environment:
        APP_BACKUP_PATH: /backups
      volumes:
        - /mnt/nas/nethelper:/backups
  ```

  On bare metal, set `APP_BACKUP_PATH` in `/etc/nethelper/backend.env` and let the sandboxed service write there (it can write only under `/var/lib/nethelper` otherwise):

  ```sh
  systemctl edit nethelper-backend     # add the two lines below
  #   [Service]
  #   ReadWritePaths=/mnt/nas/nethelper
  systemctl restart nethelper-backend
  ```

  The directory must be writable by uid 1000 (Docker) or the `nethelper` user.
- **Off-host copy over SFTP** (encrypted archives only): set a destination on the same page (host, port, user, password or key, an existing folder). After each run, archives the server lacks are copied there and the same retention applies; other files in the folder are left alone. The host key is pinned on first connect (**Save and test connection** shows it); a changed key is refused until you **Forget** it. A failed copy raises **Application backup not copied off-host** and is retried next run. To restore from the copy, fetch the archive back to `APP_BACKUP_PATH` first.
- **Encryption**: optional, with a passphrase (AES-256-GCM). Only an encrypted archive can carry `ENCRYPTION_KEY` (a setting, off by default), so a restore on a new host can read the stored credentials. Keep the passphrase somewhere other than this server: the copy NetHelper stores is lost with it. An unencrypted archive never contains the key, but it does hold device configs with their secrets.
- **Needs** `pg_dump` and `tar`. The Docker image ships `pg_dump` 17, which dumps PostgreSQL 15–17. On bare metal, install `postgresql-client` of the server's major version or newer. The page says when the tool is missing or too old.

**Restore** with NetHelper stopped. The restore checks the archive first: checksums, that it isn't from a newer NetHelper, that `pg_restore` can read it, and that `ENCRYPTION_KEY` matches the one the backup was made with. Then it replaces the database **in one transaction** (a failure leaves the database as it was), copies the files into place, and moves stored file paths when the folders differ from the backed-up host (e.g. from Docker to bare metal). Newer migrations run when NetHelper starts. `--dry-run` only checks.

Docker Compose:

```sh
docker compose stop backend
docker compose run --rm backend node scripts/app-restore.js --file /data/app-backups/<archive> --dry-run
docker compose run --rm backend node scripts/app-restore.js --file /data/app-backups/<archive>
docker compose up -d
```

To restore an archive from elsewhere, copy it into the volume first (`docker compose cp <archive> backend:/data/app-backups/`, with the backend container created), or mount its directory in the `run` command (`-v "$PWD":/restore`).

Bare metal (stops and restarts `nethelper-backend` itself):

```sh
sudo nethelper-admin restore /var/lib/nethelper/app-backups/<archive> --dry-run
sudo nethelper-admin restore /var/lib/nethelper/app-backups/<archive>
```

For an encrypted archive, the passphrase is asked for, or taken from `NETHELPER_BACKUP_PASSPHRASE` (or `--passphrase-file`). On a new host whose `ENCRYPTION_KEY` differs, the restore refuses. If the archive carries the original key, `--key-out <file>` writes it out: put it in the settings as `ENCRYPTION_KEY`, then run the restore again. `--force` restores anyway, leaving stored credentials unreadable (re-enter them in Settings).

### Manual backup (without the app)

The same data by hand, e.g. for a host where the backend doesn't start:

**Docker Compose:**

```sh
# Database
docker compose exec -T postgres pg_dump -U nethelper -Fc nethelper > nethelper-$(date +%F).dump
# Config backups + Git mirror
docker run --rm -v nethelper_nethelper-data:/data -v "$PWD":/out alpine \
  tar czf /out/nethelper-data-$(date +%F).tgz -C /data .
```

Restore into a fresh stack (`up -d postgres` first):

```sh
docker compose exec -T postgres pg_restore -U nethelper -d nethelper --clean --if-exists < nethelper-YYYY-MM-DD.dump
docker run --rm -v nethelper_nethelper-data:/data -v "$PWD":/in alpine \
  tar xzf /in/nethelper-data-YYYY-MM-DD.tgz -C /data
docker compose up -d
```

**Bare metal:**

```sh
sudo -u postgres pg_dump -Fc nethelper > nethelper-$(date +%F).dump
tar czf nethelper-data-$(date +%F).tgz -C /var/lib/nethelper config-backups config-repo
```

Restore with `pg_restore --clean --if-exists -d nethelper`, then untar into `/var/lib/nethelper`. Stop the service while you restore.

A manual restore doesn't move stored file paths: restore the files to the same location they were taken from (`/data/...` in Docker, or `/var/lib/nethelper/...` on bare metal).

---

## Upgrading

Admins see when a newer release is out: on the System Status page and next to the version at the right of the status bar (a daily look at this project's public release list on GitHub; `UPDATE_CHECK_ENABLED=false` turns it off). NetHelper never updates itself: upgrading is a command on the server.

Migrations run automatically on start in both setups, and they are forward-only, so every upgrade starts with a backup.

### One command (an install from a release tarball)

```sh
# Docker Compose, from the tree's deploy folder
./install.sh --upgrade

# Bare metal, as root
nethelper-admin upgrade
```

Both do the same things, in this order, and change nothing until the swap:

1. Find the newest release (or `--version 0.9.2` for a particular one), download it next to the current tree and check it against its published checksum. "Newest" follows the channel you run: a full release moves to the newest full release; a pre-release (e.g. `0.9.1-beta.5`) moves to the newest release of any kind, beta or full.
2. Bare metal only: install the backend's dependencies in the new tree.
3. Take an application backup with your Settings → App Backup settings (`--no-backup` skips it; a backup that fails stops the upgrade).
4. Swap the trees. The path stays the same and the old tree is kept as `<tree>.previous` (one is kept; the next upgrade replaces it). Docker carries over `deploy/.env` and `deploy/docker-compose.override.yml`; anything else you added to the old tree stays in `<tree>.previous`.
5. Start the new version and wait until it is healthy: Docker runs the new release's `install.sh` (pulls or builds, restarts), bare metal restarts `nethelper-backend`.

Notes:

- If the new version doesn't come up, nothing is rolled back for you. The command prints where the old tree and the backup are, and whether the new release has database migrations: without any, swapping the trees back is enough; with them, restore the backup first ([Backup and restore](#backup-and-restore)). Until you go back, the next upgrade is refused, so `<tree>.previous` (the last version that worked) is never replaced by it; if the new version turns out to work, delete `<tree>/.nethelper-upgrade-unhealthy` first.
- If the trees can't be swapped (a full disk, say), the old tree stays in place and bare metal starts `nethelper-backend` again.
- A release that lacks database migrations the install already has (an older release) is refused. An older release with the same migrations is not: check the version you name with `--version`.
- Bare metal: the command lists the unit, nginx site and security-headers files when the release changed them, since your install has its own copies. It never overwrites those.
- Docker: a `NETHELPER_VERSION` line in `deploy/.env` would keep the old images, so the command refuses to run until it is deleted.
- A host without internet access can point the command at a mirror: `NETHELPER_RELEASE_BASE` (a URL holding `v<version>/nethelper-<version>.tar.gz` and its `.sha256`) together with `--version`.
- The command first shipped in 0.9.1-beta.1. From 0.9.0 or older, upgrade by hand, below.

### By hand (a git checkout, or an install older than the upgrade command)

Take a backup first (Settings → App Backup → Run now).

From a release tarball, unpack the new release next to the old tree and swap them. With Docker Compose, copy `deploy/.env` (and `deploy/docker-compose.override.yml`, if you have one) into the new tree first: they live in the tree.

**Docker Compose:**

```sh
cd /opt/nethelper && git pull     # or swap in the new release
cd deploy && ./install.sh         # pulls or builds, restarts, waits for healthy
```

By hand, replace the last line with `docker compose up -d --build` (or `docker compose pull && docker compose up -d` for the release images), then `docker compose ps` until both are healthy. If `deploy/.env` sets `NETHELPER_VERSION` (older `.env.example` files did), delete that line, or the old version stays pinned; `install.sh` warns about it.

**Bare metal:**

```sh
cd /opt/nethelper && git pull            # or swap in the new release
cd backend  && npm ci --omit=dev && npx prisma generate
cd ../frontend && npm ci && npm run build   # not needed from a release tarball
systemctl restart nethelper-backend      # migrates, then starts
```

Nginx needs no reload unless its config changed; browsers pick up the new SPA on the next page load.

## Rotating the encryption key

Changing `ENCRYPTION_KEY` makes stored secrets unreadable unless they are re-encrypted:

1. Stop the backend.
2. Put the new key in the config, and keep the old one to hand.
3. Run the rotation script. It rewrites all the secrets (credentials, integrations, the Git mirror, notification webhooks, the app backup passphrase and SFTP login, automation HTTP headers, service check secrets) or none of them, and `--dry-run` previews it first.
4. Start the backend again.

The command for step 3:

```sh
# Docker Compose
docker compose run --rm -e OLD_ENCRYPTION_KEY='<old key>' backend npm run key:rotate   # preview: ... key:rotate -- --dry-run
# Bare metal (as root)
OLD_ENCRYPTION_KEY='<old key>' nethelper-admin rotate-key                              # preview: rotate-key --dry-run
```

---

## Managing users from the server

Admins manage users on the **Users** page. From the server, for a first admin or when no admin can sign in:

```sh
# Docker Compose
docker compose exec backend npm run user:manage
# Bare metal
nethelper-admin users
```

With no arguments, both open an interactive menu for listing, editing, and deleting users, and resetting passwords. `create-admin --email you@example.com --name "Your Name"` after either command creates an admin without the menu and prints a generated password once.

## Logs

In production, logs are JSON on stdout, one line per entry, and the operating system keeps them:

```sh
# Docker Compose
docker compose logs -f backend
# Bare metal
journalctl -u nethelper-backend -f
# Bare metal, as plain JSON (e.g. for jq)
journalctl -u nethelper-backend -o cat | jq .
```

**Rotation is the OS's job.** On bare metal journald keeps the journal within its own limits (`SystemMaxUse=` and `MaxRetentionSec=` in `/etc/systemd/journald.conf`; by default up to 10% of the filesystem). Docker Compose caps each container at five 10 MB files (the `local` logging driver, set in `deploy/docker-compose.yml`). To keep logs longer or elsewhere, forward them with the OS's tools: journald's `ForwardToSyslog=`, or a Docker logging driver such as `syslog` or `gelf` in `docker-compose.override.yml`.

**How much is logged**: `LOG_LEVEL` (default `info`: run summaries, state changes and problems). While reproducing a problem, set `LOG_LEVEL=debug` (`deploy/.env` or `/etc/nethelper/backend.env`) and restart; set it back afterwards, since debug logs every ping sweep and device session. `SERVICE_LOG_LEVELS=ARUBA_CENTRAL:debug` raises one area only ([`CONFIGURATION.md`](CONFIGURATION.md#logging); in Docker it goes in the [override file](CONFIGURATION.md#setting-other-variables-in-docker)).

**Log files** (bare metal; in Docker use a logging driver instead): `LOG_FILES=true` also writes `error.log`, `combined.log` and `services-*.log` (10 MB each, 5 kept, rotated by NetHelper; don't add a logrotate rule). On bare metal they go to `/var/log/nethelper`: create it first (`install -d -o nethelper -g nethelper -m 0750 /var/log/nethelper`). Installs from before 0.9.1 wrote these files by default; the old ones stay until you delete them.

## Ping monitor capacity

Every device with an IP address, network gear and watched devices alike, is pinged in one sweep per `PING_MONITOR_INTERVAL` (60 s). A device that answers costs milliseconds; one that doesn't costs its whole allowance. With the defaults (20 at once, 2 s timeout, 3 attempts):

| Device | Cost when silent | How many fill a 60 s sweep |
|---|---|---|
| Was answering, now silent | 3 pings and two 1 s gaps: 8 s | 150 |
| Already offline | 1 ping: 2 s | 600 |

**System Status → Ping monitor** (admins) shows how long the last sweep took against the interval, the last hour of sweeps, how much of every sweep goes to devices that are already offline, how large an outage the settings keep up with, and how fast the device count is growing. The history is kept in memory and starts over when the server restarts.

**When a sweep can't finish in time**, it loosens its own rules instead of running late: devices that answered last time go first, then the rest get two attempts instead of three, then one attempt with a 1 s timeout, then up to `PING_MONITOR_MAX_CONCURRENCY` (40) at once. The offline rule doesn't change (3 missed sweeps in a row), and the next sweep starts from the normal rules. While the 1 s timeout is in use, a device more than a second away (a slow WAN link) can read as silent. The card shows the rules in use; `PING_MONITOR_ADAPTIVE=false` turns this off.

Two alerts cover the monitor itself (Settings → Alerts):

- **Ping sweeps running long**: three sweeps in a row took longer than the interval even on the loosest rules. Offline devices are being noticed late. Clears on the first sweep that finishes in time.
- **Ping monitor near capacity**: over the last 6 hours a typical sweep used 70% or more of the interval, or half the sweeps only finished in time on loosened rules. A short outage does not raise it; a standing load does, most often many devices that never answer. It needs 6 hours of sweeps after a restart before it judges.

Loosened rules during an outage raise no alert of their own: the devices' own offline alerts already say what happened.

What to do about a standing load: delete watched devices that are gone for good, raise `PING_MONITOR_BATCH_SIZE` (each slot is one short-lived `ping` process), or lengthen `PING_MONITOR_INTERVAL` (offline is then noticed later: three intervals). In Docker these go in the [override file](CONFIGURATION.md#setting-other-variables-in-docker).

## NetHelper's own alerts

Once a minute NetHelper checks itself and raises ordinary alerts (the bell, the Alerts page, your notification channels). Each rule can be turned off or given another severity under **Settings → Alerts**; `HEALTH_WATCH_ENABLED=false` turns the checks off altogether (in Docker, in the [override file](CONFIGURATION.md#setting-other-variables-in-docker)). The two ping-monitor alerts above, **NetHelper has no network** and the three application-backup alerts are separate from these.

| Alert | Raised when | Clears when | What to do |
|---|---|---|---|
| **Scheduled work running long** | Three runs in a row of cloud sync, the cloud status refresh, the cloud alarm poll, topology collection, port client collection or a config backup schedule took longer than the time between runs. | The first run that finishes in time. | Lengthen that job's interval, or raise its concurrency (`TOPOLOGY_CONCURRENCY`, `PORT_CLIENT_CONCURRENCY`). A config backup schedule backs up one device at a time: split a large schedule or run it less often. |
| **Scheduled work stopped** | The ping sweep, cloud sync, status refresh, alarm poll, topology or port client collection has not finished a run for three of its intervals (at least 10 minutes). | A run finishes. | Check Redis and the queues on System Status, then restart the backend. The alert says when a run started and never returned. |
| **NetHelper has no network** | For two minutes the server has had no network route to any device. Pings and service checks pause meanwhile, devices keep their last status, and reports count the time as not measured. Not detected in Docker's bridge network, where the container's own interface stays up. | A route to any device is back. | Check the server's network adapter, cable or virtual switch, and its IP address and gateway. |
| **Low disk space** | A volume holding config backups, application backups, the Git mirror or logs has under 10% free (or under 1 GB on a volume of 10 GB or more). Folders on one volume share one alert. | Above 15% and 2 GB. | Free space, shorten backup retention, or move the folder to a larger volume. |
| **NetHelper responding slowly** | For five minutes the backend's event loop has been 250 ms or more behind. | It stays under 100 ms. | System Status shows what is busy: a long run under Scheduled work, a queue backlog, CPU at its limit. |
| **Database near connection limit** | PostgreSQL has 85% or more of `max_connections` in use (every database on the server counts). | Under 70%. | Raise `max_connections`, or add `connection_limit=<n>` to `DATABASE_URL` when other applications share the server ([in Docker](CONFIGURATION.md#setting-other-variables-in-docker)). |
| **Live monitoring at its limit** | Devices with Always monitor on are not monitored because `LIVE_MAX_CONNECTIONS` sessions are in use. | Sessions are free again. | Turn Always monitor off where it isn't needed, or raise the limit. |

Notifications for these alerts, and for **Application backup overdue**, bypass the job queue, so they still go out while Redis is down.

When the mail server or webhook can't be reached at all (no network, no DNS, connection refused), any notification is held for up to 24 hours, tried again every few minutes, and sent as one digest that says when each alert happened. The channel shows the last error meanwhile. A normal stop or restart of NetHelper keeps what is held; a crash or power loss does not. A webhook that times out or answers with an error is not held, because the message may have arrived.

A scheduled run that would start while the previous run of the same job is still going is skipped, not run beside it. **System Status → Scheduled work** shows each job's last run against its interval, runs in the last 24 hours, and how many were skipped. That view is kept in memory and starts over when the server restarts, so "stopped" is counted from the restart. Each job's chart button shows its hourly totals over up to 90 days (run time against the interval, failures, skipped runs), kept in the database for `SYSTEM_HISTORY_RETENTION_DAYS`; the Cloud integrations card has the same for each integration's API calls.

## Health probes

For a load balancer or monitoring: `/health` (liveness) and `/health/ready` (database and Redis; 503 when either is down), without authentication. Docker Compose: `http://<host>:8080/health`, passed through the bundled nginx to the backend. Bare metal: `127.0.0.1:3000/health` on the host, or through your nginx site.
