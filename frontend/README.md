# NetHelper — Frontend

Vue 3 SPA for NetHelper: device inventory and status, discovery, configuration backups and diffs, cloud integrations, user administration, and the (experimental) automation builder.

> Architecture: [`../docs/MULTI_VENDOR_ROADMAP.md`](../docs/MULTI_VENDOR_ROADMAP.md). Contributor workflow: [`../CONTRIBUTING.md`](../CONTRIBUTING.md). Installing: [`../docs/INSTALL.md`](../docs/INSTALL.md). This file covers local development only.

## Development

Needs Node 22+ and a running backend ("Developing" in the [README](../README.md#developing)).

```sh
npm ci
npm run dev              # http://localhost:5173
```

The dev server proxies `/api` and `/socket.io` to the backend, so the SPA calls its own origin as it does behind nginx. No `.env` is needed for a backend on localhost:3000; for one elsewhere, or another hostname, set `DEV_PROXY_TARGET` / `DEV_ALLOWED_HOSTS` in `frontend/.env` (from `.env.example`; [all settings](../docs/CONFIGURATION.md#frontend)).

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Production build into `dist/`; also the quickest full check of the app |
| `npm run preview` | Serve the built `dist/` locally |
| `npm run test:unit` / `test:watch` | Vitest (`tests/unit/*.spec.js`). Includes parity specs that compare the frontend's mirrored lists (vendors, statuses, alert rules, automation nodes, ...) with the backend's, so the backend's dependencies must be installed too |
| `npm run lint` / `lint:fix` | ESLint over `src/` |
| `npm run ci` | Lint, unit tests, and build |

## Layout

```
src/
  views/        one folder per page (devices, topology, activity, alerts, automations, settings, system, users, ...)
  components/   pieces by feature
  stores/       Pinia stores
  services/     API clients (axios, JWT refresh in services/api.js) and the Socket.io client
  models/       display logic and lists mirrored from the backend (parity-tested)
  composables/, utils/, plugins/   shared hooks, helpers, Vuetify and theme setup
  router/       routes and the auth/role guard
nginx/          production nginx config for the Docker image
```

New features follow the `devices` pattern: a singleton service in `services/`, a Pinia store in `stores/`, and a view in `views/<feature>/`. Show notifications through `useNotificationsStore()`.
