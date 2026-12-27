# Installing NetHelper

The short version is in the [README](../README.md#install): unpack a release and run `deploy/install.sh`. This page is the long version: what the installer does, Docker Compose by hand, bare metal, TLS, and where the data lives.

Afterwards: [`GETTING_STARTED.md`](GETTING_STARTED.md) for the first hour in the app, and [`OPERATIONS.md`](OPERATIONS.md) for backups, upgrades and key rotation. What's supported, known limitations, and how to report problems: [`SUPPORT.md`](SUPPORT.md). Every setting: [`CONFIGURATION.md`](CONFIGURATION.md).

Two supported ways to run NetHelper:

- **Docker Compose**: everything, including Postgres and Redis, in containers. Quickest to stand up.
- **Bare metal**: systemd runs the backend and nginx serves the UI, on a Debian or Ubuntu host with Postgres and Redis from the distro.

Either way, the browser talks to one origin: nginx serves the SPA and proxies `/api` and `/socket.io` to the backend. You don't need `CORS_ORIGINS` unless the UI is served from somewhere else.

## Requirements

### Host

| | |
|---|---|
| OS | Linux. Tested: Debian 13 (trixie), both ways, on clean VMs. Debian 12 and Ubuntu 24.04 should work the same but haven't been run end to end. Bare metal needs systemd and apt (Debian/Ubuntu). |
| CPU | **amd64 only**: the release images are amd64, and other architectures haven't been tried. |
| Size | Development and the test installs run on 2 vCPU and 4 GB RAM; the backend process uses about 200 MB, plus PostgreSQL and Redis. NetHelper hasn't been load-tested: see [Scale](#scale) for the limits known today. |
| Disk | A few GB for the system and images, plus growth: config backups (a file per changed config), application backup archives (each holds a database dump; 14 kept by default) and the database (device events, kept 30 days). The **Low disk space** alert watches these folders. |
| Clock | Keep the clock in sync (NTP, e.g. `systemd-timesyncd`): sign-in tokens, cloud API tokens and every timestamp depend on it. |
| Instances | Run **one** backend. Live monitoring, alert timers and cloud streams are held in memory, so a second instance would duplicate sessions and events. |

### Software

- **Docker Compose**: Docker Engine 24+ with Compose v2 (2.24+ for the host-network override). Installs PostgreSQL 15 and Redis 7 in containers itself. [Installing Docker](#install-docker).
- **Bare metal**: Node.js 24 (22 works until its support ends on 2027-04-30), PostgreSQL 15+ (and `postgresql-client` of the server's major version or newer), Redis 7+, nginx, `nmap`, `iproute2`, `iputils-ping`, `git`, `openssh-client`, `tar`. [Packages](#bare-metal-systemd--nginx).
- **Browser**: a current Firefox, Chrome, Edge or Safari.

### Network

Inbound: browsers reach the UI on **8080/tcp** (Docker, `HTTP_PORT`) or **80 and 443/tcp** (bare metal nginx); add 443 if you put TLS in front of Docker. Nothing else needs to be reachable from outside the host.

Outbound, from the NetHelper host:

| To | Port | For |
|---|---|---|
| Devices you monitor | ICMP echo | Status (ping monitor) |
| AOS-CX switches | 443/tcp (HTTPS, and a WebSocket for the Live tab) | REST: backups, polls, Map, Ports, Live |
| Junos switches | 830/tcp, then 22/tcp | NETCONF over SSH; the SSH CLI when NETCONF is off |
| AOS-S, Cisco IOS/IOS-XE | 22/tcp | SSH CLI |
| Subnets you scan | nmap ping and port probes | Discovery (only on networks you're responsible for) |
| Aruba Central | 443/tcp: your cluster's `<cluster>.api.central.arubanetworks.com`, and `sso.common.cloud.hpe.com` or `global.api.greenlake.hpe.com` for tokens | Central integration |
| Juniper Mist | 443/tcp: your region's `api.<region>.mist.com` and `api-ws.<region>.mist.com` (event stream) | Mist integration |
| Cisco Meraki | 443/tcp: `api.meraki.com` (or `api.meraki.ca`/`.cn`/`.in`, `api.gov-meraki.com`) | Meraki integration |
| `api.github.com` | 443/tcp | Daily update check (`UPDATE_CHECK_ENABLED=false` turns it off) |
| `github.com` (downloads come from `*.githubusercontent.com`), `ghcr.io`, Docker Hub | 443/tcp | Installing and upgrading: release downloads, images. A local build also needs the npm registry |
| Your mail server, webhooks, Git remote, SFTP server | as configured | Notifications, the Git mirror, off-host app backups |

An outbound HTTP proxy hasn't been tested; give the backend direct access to the hosts it needs. NetHelper doesn't verify device TLS certificates (switches ship self-signed ones; see [`SECURITY.md`](../SECURITY.md)).

### Privileges

- Installing needs root (or a member of the `docker` group for Docker).
- The ping monitor needs `CAP_NET_RAW`: the Docker service and the systemd unit both grant it, and nothing else.
- Discovery reads MAC addresses from the host's ARP table only on the host's own L2 segments, and in Docker only with [host networking](#network-access-and-discovery). Hosts on other VLANs get theirs from the switches (Port Identity). No extra capability is needed for either.

### Scale

Estimated from code defaults, not load-tested:

| Area | Practical limit today | Tunable |
|---|---|---|
| Ping monitoring (60 s sweep) | ~600 devices if every one is silent, ~2,400 once the sweep loosens its rules, several thousand when most answer | `PING_MONITOR_BATCH_SIZE`, `PING_MONITOR_INTERVAL` ([capacity](OPERATIONS.md#ping-monitor-capacity)) |
| Config backup run | ~1,000–2,000 devices in 6 h (one device at a time, 10–20 s each) | split schedules |
| Live monitoring | 200 devices | `LIVE_MAX_CONNECTIONS` |
| Topology and Port Identity | thousands of switches per cycle (4 at a time) | `TOPOLOGY_CONCURRENCY`, `PORT_CLIENT_CONCURRENCY` |
| Discovery | about a /20 per scan (a /16 is accepted but likely times out) | `DISCOVERY_SCAN_TIMEOUT` |
| Network Map | a few hundred nodes per view | the map's site filter |
| Signed-in users | 100–200 | |
| Sessions on one device | 2 at a time (AOS-CX allows 6 per user) | `DEVICE_SESSION_LIMIT` |

### Before you install

- [ ] A Linux amd64 host with the clock synced, and the ports above open.
- [ ] Docker Engine 24+ and Compose 2.24+ (or the bare-metal packages).
- [ ] A place, off this host, to keep `ENCRYPTION_KEY` and backup copies.
- [ ] A DNS name and certificate, if anyone will reach it beyond a lab ([TLS](#tls)).
- [ ] For setup afterwards: cloud API credentials and a device account per platform ([`GETTING_STARTED.md`](GETTING_STARTED.md#before-you-start)).

## Get a release

Each release on GitHub has `nethelper-<version>.tar.gz` (the source plus a prebuilt UI, so bare metal skips the frontend build) and its checksum. Unpack it at `/opt/nethelper`; every command on this page runs from that tree:

```sh
base=https://github.com/bryanbuck/nethelper/releases/download/v0.9.3
curl -fLO "$base/nethelper-0.9.3.tar.gz" -fLO "$base/nethelper-0.9.3.tar.gz.sha256"
sha256sum -c nethelper-0.9.3.tar.gz.sha256
tar xzf nethelper-0.9.3.tar.gz && mv nethelper-0.9.3 /opt/nethelper
```

Install from a release, not a `git clone`, unless you're working on the code: see [From source](#from-source-a-git-checkout).

---

## Docker Compose

### Install Docker

Requirements: Docker Engine 24+ with Compose v2 (2.24+ for the host-network override). The distro's `docker.io` package is often older; Docker's own repository is the simplest route (tested on Debian 13: Engine 29, Compose 5):

```sh
apt install ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $VERSION_CODENAME stable" \
  > /etc/apt/sources.list.d/docker.list
apt update && apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

(On Ubuntu, use `linux/ubuntu` in both URLs.)

### Run the installer

```sh
cd /opt/nethelper/deploy
./install.sh
```

It asks whether to use host networking (MAC addresses in discovery; see **Network access and discovery** below) and for the first admin's email and name. At the end it prints the address to sign in at and the admin's generated password. It prints every Docker command before running it. In order, it:

1. checks Docker and Compose;
2. creates `deploy/.env` with generated secrets. If the file exists, it only fills in required secrets that are empty and never changes a value you set;
3. pulls the release images, or builds them on this host;
4. starts the stack and waits until it is healthy;
5. creates the first admin if there are no users yet.

It doesn't install Docker, set up TLS, or take backups. `./install.sh --help` lists the options. Unattended: `./install.sh -y --admin-email you@example.com --admin-name "Your Name"`; set `NETHELPER_ADMIN_PASSWORD` in your environment to choose the password. `./install.sh --env-only` only writes `deploy/.env`, if you'd rather run Compose yourself (next section).

**Prebuilt images.** Releases publish `ghcr.io/bryanbuck/nethelper-backend` and `nethelper-frontend` (amd64), which pull without a login. In a git checkout that isn't a release tag (the release images wouldn't match it), or when the pull fails, the script builds the images on this host instead: a few minutes, with access to the npm registry.

Back up `deploy/.env` afterwards: its `ENCRYPTION_KEY` decrypts every stored credential (see [Backup and restore](OPERATIONS.md#backup-and-restore)). Then sign in, change the admin's password, and follow [`GETTING_STARTED.md`](GETTING_STARTED.md).

### Installing by hand

```sh
cd /opt/nethelper/deploy
cp .env.example .env
# Fill in the five secrets; one per line, e.g.:
#   openssl rand -hex 32
$EDITOR .env
docker compose up -d --build
docker compose ps          # backend and frontend should become "healthy"
```

The backend applies database migrations every time it starts, and does nothing when the schema is already current. `RUN_MIGRATIONS=false` turns that off (set it in the [override file](CONFIGURATION.md#setting-other-variables-in-docker)).

### First admin

There's no self-signup. `install.sh` creates the first admin; by hand, once the backend is healthy:

```sh
docker compose exec backend npm run user:manage -- create-admin --email you@example.com --name "Your Name"
```

It prints a generated password once. To choose it instead, export `NETHELPER_ADMIN_PASSWORD` in your shell and add `-e NETHELPER_ADMIN_PASSWORD` (the name only, so the password stays out of your shell history) after `exec`. Then:

1. Browse to `http://<host>:8080` (or your `HTTP_PORT`) and sign in.
2. Change the password from the account menu (top right).
3. Add everyone else on the **Users** page.

### Network access and discovery

**Recommended layout: NetHelper on the management VLAN, everything else over routing.** Put the host on the network your switches' and controllers' management addresses are on, and let routing reach the rest. Ping monitoring, SSH, REST, NETCONF, the cloud APIs and Discovery's sweeps all work across routed subnets. Nothing needs the host to sit on a VLAN to see it.

MAC addresses, the one thing Discovery can't get from across a router, come from two places, and a third source identifies hosts without one:

| Source | Covers | Needs |
|---|---|---|
| The host's own ARP table, read after each sweep | Hosts on the host's own L2 segments | Bare metal, or Docker with host networking (below) |
| Port Identity: each switch's MAC and ARP tables and DHCP snooping bindings | Every VLAN your switches carry, with the switch port and VLAN as well | A credential on the switches, and on the device that routes each VLAN (its ARP table pairs MACs with IPs) |
| Cloud inventories (Central, Mist, Meraki) | Cloud-managed devices, matched by MAC or, on a routed subnet, by IP: vendor, type, name, serial and, for a match by IP, the MAC | An active cloud integration |

So a VLAN routed on a device NetHelper doesn't read (a firewall, an unsupported router) gives Port Identity MACs but not their IPs, and Discovery hosts on it come back without a MAC. Discovery's results say where each MAC came from (the sweep, the server's ARP table, Port Identity or a cloud), and for a host without one, why: a routed subnet, Port Identity turned off, several MACs on the address, or Docker's bridge network.

**More interfaces or 802.1Q subinterfaces on the host** work too, on bare metal or with host networking: Discovery's auto-detect scans every subnet the host has an address on (Docker, libvirt and other container/VM bridges are left out), and the ARP table covers each of those segments. NetHelper doesn't set these up; configure them in the host's network configuration. Think twice before doing it: a NetHelper host with an address on every user, IoT or guest VLAN bypasses the firewall between them, and it already holds credentials for every switch. A multi-homed Linux host also needs its routing right (return traffic, `rp_filter`, the source address a switch's ACL expects). Port Identity gives the same MAC addresses without either problem.

**Docker's bridge network (the default).** The backend reaches devices through Docker's NAT, which covers everything above except the host's own ARP table: hosts discovered on the local L2 segment come back **without MAC addresses or vendors**. NetHelper also can't tell there when the host itself loses its network, so its devices then read as offline. Auto-detect is off as well, because the container sees only its own Docker network: name the subnets to scan (a Run Discovery automation step must list them too). To get both, use the host-network override (`./install.sh --host-network` sets it up). By hand, turn it on in `deploy/.env`, not with `-f` flags:

```sh
# deploy/.env
COMPOSE_FILE=docker-compose.yml:docker-compose.host-network.yml
```

```sh
docker compose up -d --build
```

Every `docker compose` command then loads the override, which matters: a command given only `docker-compose.yml` (for example a `docker compose run`) recreates Postgres and Redis without the ports the host-network backend needs, and the backend loses its database. Setting `COMPOSE_FILE` also stops Compose from loading `docker-compose.override.yml` by itself. If you have one (the Git mirror key below), add it to the list: `COMPOSE_FILE=docker-compose.yml:docker-compose.host-network.yml:docker-compose.override.yml`.

With the override, the backend and nginx share the host's network. The API listens on 127.0.0.1:3000 only, Postgres and Redis are published on 127.0.0.1 only (so ports 3000, 5432 and 6379 must be free on the host: not with a host PostgreSQL or Redis), and the UI listens on `HTTP_PORT` on every interface.

### TLS

The bundled nginx speaks plain HTTP on `HTTP_PORT`. Without TLS, sign-in passwords and the credentials you enter cross the network in clear text: run plain HTTP only on a trusted management network. (A browser that tries `https://` on that port, e.g. Firefox's HTTPS-Only Mode, shows `SSL_ERROR_RX_RECORD_TOO_LONG`.)

To put the host's nginx in front (any TLS proxy works: Caddy, Traefik, a load balancer):

1. In `deploy/.env` set `HTTP_BIND=127.0.0.1` (the proxy is on this host) and `TRUST_PROXY=2` (two proxies: yours, then the bundled one, so rate limits see real client IPs). Run `docker compose up -d`.
2. Add a site like this to the host's nginx (certificates from certbot or your own CA):

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    listen 443 ssl;
    http2 on;
    server_name nethelper.example.com;
    ssl_certificate     /etc/letsencrypt/live/nethelper.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nethelper.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:8080;   # the bundled UI (HTTP_PORT)
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;          # Socket.io
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 1h;
        add_header Strict-Transport-Security "max-age=31536000" always;
    }
}
```

The bundled nginx already adds the security headers and proxies `/api`, `/socket.io` and `/health`. With the host-network override the UI listens on every interface regardless of `HTTP_BIND`: firewall `HTTP_PORT` so only the host nginx reaches it. (`http2 on;` needs nginx 1.25.1+; on older nginx write `listen 443 ssl http2;` instead.)

### Where data lives

Named volumes:

| Volume | Contents |
|---|---|
| `nethelper_pgdata` | PostgreSQL database |
| `nethelper_redisdata` | Redis (job queues, token cache; rebuildable) |
| `nethelper_nethelper-data` | `/data/config-backups` (flat config files), `/data/config-repo` (Git mirror), `/data/git-known_hosts` (the mirror's SSH host key), and `/data/app-backups` (application backups; see [Backup and restore](OPERATIONS.md#backup-and-restore)) |

To mirror backups to a remote over SSH, mount the key read-only into the backend container, then enter that path under Settings → Git Mirror. For example, create `deploy/docker-compose.override.yml`:

```yaml
services:
  backend:
    volumes:
      - /srv/nethelper/git_ed25519:/run/secrets/git_ed25519:ro
```

With the host-network override, add this file to `COMPOSE_FILE` (see above); otherwise Compose ignores it. The remote must be private: device configs contain secrets. On GitHub, add the public key as a deploy key with write access.

The mounted file must be readable by uid 1000. The remote's host key is accepted on first use and remembered in `/data/git-known_hosts`, on the data volume, so it survives recreating the container. To pin the key instead of trusting the first connection, write it there before the first push (`ssh-keyscan <host>`, checked against the fingerprint your Git server publishes).

Logs and health probes: [`OPERATIONS.md`](OPERATIONS.md#logs).

---

## Bare metal (systemd + nginx)

Tested layout (adjust the unit file if yours differs):

| Path | Contents |
|---|---|
| `/opt/nethelper` | The code (a checkout of this repository, or a release tarball) |
| `/etc/nethelper/backend.env` | Configuration and secrets (mode 0640, owner `root:nethelper`) |
| `/var/lib/nethelper` | Config backups, the Git mirror and application backups; also the service user's home |

1. **Packages.** Install Node.js 24 at `/usr/bin/node`. Node 20 is end-of-life and doesn't work, and Node 22 gets no security fixes after 2027-04-30, so where the distro ships an older one, use NodeSource:

   ```sh
   curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
   apt install nodejs
   ```

   Then the rest:

   ```sh
   apt install postgresql postgresql-client redis-server nginx nmap iproute2 iputils-ping git openssh-client
   ```

   Tested on Debian 13 with PostgreSQL 17, Redis 8 and nginx 1.26.

2. **Service user, directories, and the admin helper**:

   ```sh
   useradd --system --home-dir /var/lib/nethelper --shell /usr/sbin/nologin nethelper
   install -d -o nethelper -g nethelper -m 0750 /var/lib/nethelper
   install -d -o root -g nethelper -m 0750 /etc/nethelper
   ln -s /opt/nethelper/deploy/systemd/nethelper-admin /usr/local/sbin/nethelper-admin
   ```

   `nethelper-admin` (run as root) writes the settings file and runs the backend's user and key-rotation scripts as the `nethelper` user with that file loaded. `nethelper-admin --help` lists its commands.

3. **Configuration**:

   ```sh
   nethelper-admin init-env
   ```

   This writes `/etc/nethelper/backend.env` (mode 0640, group `nethelper`) from `deploy/systemd/backend.env.example`, with generated values for `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ENCRYPTION_KEY`, `REDIS_PASSWORD` and the database password in `DATABASE_URL`. It prints the database and Redis passwords for the next step. It never overwrites an existing file. By hand: copy the template there (`install -o root -g nethelper -m 0640 …`) and fill in those values, each from `openssl rand -hex 32`. Never start from `backend/.env.example`: that one is for development.

   Don't add `NODE_ENV`, `BIND_ADDRESS`, `TRUST_PROXY`, `LOG_DIR`, or the backup paths. The unit sets them, and systemd lets this file override the unit: a copied development value such as `LOG_DIR=./logs` makes the service crash-loop (it can't write inside `/opt`), and `NODE_ENV=development` would run it in development mode on every interface.

4. **Database and Redis**, with the passwords `init-env` printed:

   ```sh
   sudo -u postgres createuser nethelper
   sudo -u postgres psql -c "ALTER USER nethelper PASSWORD '<database password>'"
   sudo -u postgres createdb -O nethelper nethelper
   ```

   Redis: set `requirepass <redis password>` in `/etc/redis/redis.conf` and restart it.

5. **Dependencies and build**:

   ```sh
   cd /opt/nethelper/backend  && npm ci --omit=dev && npx prisma generate
   cd /opt/nethelper/frontend && npm ci && npm run build   # produces dist/
   ```

   A release tarball already contains `frontend/dist`, so skip the second line.

6. **Backend service.** It migrates the database, then starts:

   ```sh
   cp /opt/nethelper/deploy/systemd/nethelper-backend.service /etc/systemd/system/
   systemctl daemon-reload && systemctl enable --now nethelper-backend
   curl -s 127.0.0.1:3000/health/ready     # {"status":"ready",...}
   ```

7. **nginx and TLS.** Install the site and set `server_name`:

   ```sh
   cp /opt/nethelper/frontend/nginx/security-headers.conf /etc/nginx/snippets/nethelper-security-headers.conf
   cp /opt/nethelper/deploy/nginx/nethelper.conf /etc/nginx/sites-available/
   ln -s ../sites-available/nethelper.conf /etc/nginx/sites-enabled/
   $EDITOR /etc/nginx/sites-available/nethelper.conf   # server_name and the ssl_certificate paths
   ```

   With your own CA's certificate (or, for a lab, a self-signed one with the host's name and IP in `subjectAltName`), point `ssl_certificate*` at it and run `nginx -t && systemctl reload nginx`.

   With Let's Encrypt, nginx won't load the site until the certificate exists, and certbot needs the site to answer. Start on the distro's self-signed certificate, then switch:

   ```sh
   apt install ssl-cert certbot          # ssl-cert provides the snakeoil pair
   # in the site, temporarily:
   #   ssl_certificate     /etc/ssl/certs/ssl-cert-snakeoil.pem;
   #   ssl_certificate_key /etc/ssl/private/ssl-cert-snakeoil.key;
   install -d /var/www/letsencrypt
   nginx -t && systemctl reload nginx
   certbot certonly --webroot -w /var/www/letsencrypt -d nethelper.example.com
   # put the /etc/letsencrypt/live/... paths back, then:
   nginx -t && systemctl reload nginx
   ```

   Renewals use the same webroot; add `--deploy-hook "systemctl reload nginx"` to the certbot command so nginx picks up each renewed certificate.

8. **First admin.** It prints a generated password once (or set `NETHELPER_ADMIN_PASSWORD` to choose it). Change it after signing in, then add other users on the Users page:

   ```sh
   nethelper-admin users create-admin --email you@example.com --name "Your Name"
   ```

   `nethelper-admin users` with no arguments opens the interactive user menu.

The unit is sandboxed: its only capability is `CAP_NET_RAW` (ping), and it can write only to `/var/lib/nethelper` and `/var/log/nethelper` (another path for app backups needs a [`ReadWritePaths=` drop-in](OPERATIONS.md#application-backups-built-in)). Put Git mirror SSH keys under `/var/lib/nethelper/.ssh/` (owner `nethelper`, mode 0600); the remote's host key is remembered in `/var/lib/nethelper/git-known_hosts`.

Logs: [`OPERATIONS.md`](OPERATIONS.md#logs).

---

## From source (a git checkout)

A `git clone` installs the same way, but `master` isn't a release: `install.sh` builds the images on the host (a few minutes, with npm registry access), bare metal must build the UI (step 5), and the one-command upgrade refuses a checkout ([upgrade by hand](OPERATIONS.md#by-hand-a-git-checkout-or-an-install-older-than-the-upgrade-command)). Use it to try a branch; for a development environment see "Developing" in the [README](../README.md#developing) and [`CONTRIBUTING.md`](../CONTRIBUTING.md).

Next: [`GETTING_STARTED.md`](GETTING_STARTED.md) for the device accounts each platform needs and the first hour in the app.
