# NetHelper

Multi-vendor network inventory, monitoring, and configuration backup. NetHelper keeps one view of your switches, access points, and gateways, whether they're managed through a cloud controller (Aruba Central, Juniper Mist) or reached directly (AOS-CX REST, AOS-S SSH, Junos NETCONF, Cisco IOS/IOS-XE SSH). It tracks their status and keeps versioned, diffable backups of their configurations.

**Status: 0.9** (`VERSION`), open to anyone who wants to try it. Pre-1.0: behavior may still change between minor versions, and automations are experimental. What works, what has been tested on real equipment, what doesn't work yet, and how to report problems: [`docs/SUPPORT.md`](docs/SUPPORT.md).

| | |
|---|---|
| [![The Devices page: cloud-managed and directly managed devices from three vendors in one table](docs/images/devices.png)](docs/images/devices.png) | [![A switch's Live tab: per-port link, PoE, VLAN and throughput](docs/images/live.png)](docs/images/live.png) |
| **Devices**: every vendor and management plane in one inventory | **Live**: port link, PoE, VLANs and throughput as they change (AOS-CX) |
| [![The Network Map of one site, drawn from LLDP and CDP neighbors](docs/images/map.png)](docs/images/map.png) | [![The automation builder with a workflow that reacts to a configuration change](docs/images/automation.png)](docs/images/automation.png) |
| **Network Map**: drawn from LLDP/CDP neighbors | **Automations** (experimental): react to alerts, schedules and config changes |

The screenshots show a made-up inventory.

## Install

You need a Linux amd64 host with Docker Engine 24+ and the Compose plugin (Debian 13 is tested), and network reach from it to your devices' management addresses: ICMP, plus HTTPS (AOS-CX), NETCONF 830 (Junos) or SSH (AOS-S, Cisco IOS). The full list, sizing and a pre-install checklist: [Requirements](docs/INSTALL.md#requirements).

As root, download the release, check it, unpack it, and run the installer:

```sh
base=https://github.com/bryanbuck/nethelper/releases/download/v0.9.3-beta.2
curl -fLO "$base/nethelper-0.9.3-beta.2.tar.gz" -fLO "$base/nethelper-0.9.3-beta.2.tar.gz.sha256"
sha256sum -c nethelper-0.9.3-beta.2.tar.gz.sha256
tar xzf nethelper-0.9.3-beta.2.tar.gz && mv nethelper-0.9.3-beta.2 /opt/nethelper
cd /opt/nethelper/deploy && ./install.sh
```

The installer generates the secrets, pulls the images, starts everything, and asks for the first admin's email and name. At the end it prints the address to sign in at (`http://<host>:8080`) and the admin's generated password. Then:

1. Keep a copy of `/opt/nethelper/deploy/.env` somewhere safe: its `ENCRYPTION_KEY` decrypts every stored credential.
2. Sign in and follow [Getting started](docs/GETTING_STARTED.md): connect your clouds, add devices and their credentials, take the first backups.
3. Beyond a lab, [put TLS in front](docs/INSTALL.md#tls): the installer serves plain HTTP.

Later, `./install.sh --upgrade` in the same folder moves to the newest release ([Upgrading](docs/OPERATIONS.md#upgrading)).

Without Docker, NetHelper runs on Debian or Ubuntu with systemd, nginx, PostgreSQL and Redis: [bare metal](docs/INSTALL.md#bare-metal-systemd--nginx).

## Documentation

| I want to… | Read |
|---|---|
| Install it another way, set up TLS, or see what the installer does | [`docs/INSTALL.md`](docs/INSTALL.md) |
| Set it up after the install: clouds, devices, credentials, backups, users | [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md) |
| Back it up, restore it, upgrade it, rotate the encryption key | [`docs/OPERATIONS.md`](docs/OPERATIONS.md) |
| Know what is supported and what has been tested on real equipment | [`docs/SUPPORT.md`](docs/SUPPORT.md) |
| Change a setting | [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) |
| Let an AI assistant (Claude Code, Claude Desktop, other MCP clients) read NetHelper | [`docs/MCP.md`](docs/MCP.md) |
| Feed Prometheus, Zabbix, Nagios or Grafana from NetHelper | [`docs/METRICS.md`](docs/METRICS.md) |
| Have automations ask a model (alert triage, config change explanations, shift reports, outage investigations) | [`docs/AI_STEPS.md`](docs/AI_STEPS.md) |
| Report a problem | [`docs/SUPPORT.md`](docs/SUPPORT.md#reporting-a-problem) |
| Report a vulnerability, or read the security model | [`SECURITY.md`](SECURITY.md) |
| See what changed in a release | [`CHANGELOG.md`](CHANGELOG.md) |

## Developing

To work on the code (to run NetHelper, use [Install](#install) above):

```sh
git clone https://github.com/bryanbuck/nethelper.git && cd nethelper
```

```
backend/    Node.js API: Express, Prisma (PostgreSQL), Bull (Redis), Socket.io
frontend/   Vue 3 SPA: Vuetify, Pinia, Vite
deploy/     Installer, Docker Compose, systemd, nginx
docs/       Install and operations guides, architecture, roadmap, configuration, support matrix
```

Needs Node 22+ (`.nvmrc`), PostgreSQL 15+ and Redis 7+ running locally, and on the backend host `nmap`, `iproute2`, `iputils-ping`, `git`, `openssh-client`, `postgresql-client` and `tar` (discovery, ping, the Git mirror and app backups; the rest of the app runs without them).

A database user that may create databases (`npm run db:migrate` runs `prisma migrate dev`, which needs a scratch "shadow" database):

```sh
sudo -u postgres createuser --createdb nethelper
sudo -u postgres psql -c "ALTER USER nethelper PASSWORD '<password>'"
sudo -u postgres createdb -O nethelper nethelper
```

Then, in two terminals:

```sh
cd backend  && npm ci && cp .env.example .env   # set DATABASE_URL; the placeholder secrets only warn in development
npm run db:migrate
npm run user:manage -- create-admin --email you@example.com --name "Your Name"   # prints a password once
npm run dev                                     # API on :3000

cd frontend && npm ci && npm run dev            # UI on http://localhost:5173, proxies /api to :3000
```

Without network gear, add a few hosts on your LAN as watched devices (Devices → Watched, or a Discovery scan of your own subnet): they need only ping. Every test runs without a database or a device (Prisma, Redis and the transports are mocked), and `e2e/` drives the whole app against a stand-in Cisco switch ([`e2e/README.md`](e2e/README.md)).

`npm run ci` in each tier runs lint and tests (and, in the frontend, the production build); GitHub Actions runs both on every pull request. See [`CONTRIBUTING.md`](CONTRIBUTING.md).

Architecture: [`docs/MULTI_VENDOR_ROADMAP.md`](docs/MULTI_VENDOR_ROADMAP.md). Forward-looking work: [`docs/ROADMAP_AND_TODO.md`](docs/ROADMAP_AND_TODO.md).

## License

GNU Affero General Public License v3.0 or later. See [`LICENSE`](LICENSE).

Third-party data: `backend/src/data/oui.tsv` (MAC address prefixes and organization names) is generated from the IEEE Registration Authority's public MA-L, MA-M and MA-S listings (<https://standards-oui.ieee.org/>). IEEE does not assert copyright in the listing or restrict its distribution; it asks that the list be obtained from IEEE and updated regularly, which `npm run oui:update` does.
