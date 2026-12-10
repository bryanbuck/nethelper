# NetHelper — Backend

Node.js API: Express, Prisma (PostgreSQL), Bull (Redis), Socket.io. Setting up a development environment: "Developing" in the [README](../README.md#developing). Workflow and conventions: [`CONTRIBUTING.md`](../CONTRIBUTING.md), [`docs/CONVENTIONS.md`](../docs/CONVENTIONS.md). Architecture: [`docs/MULTI_VENDOR_ROADMAP.md`](../docs/MULTI_VENDOR_ROADMAP.md).

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with reload, port 3000 |
| `npm test` / `npm run test:watch` | Jest. Prisma, Redis and every device transport are mocked: no database or network needed |
| `npm run ci` | Lint + tests (what CI runs) |
| `npm run db:migrate` | `prisma migrate dev`: apply migrations and create new ones (needs a user that may create databases) |
| `npm run db:deploy` | Apply pending migrations only (what production runs on start) |
| `npm run db:generate` | Regenerate the Prisma client (also runs on `npm ci`) |
| `npm run setup` | install + generate + migrate in one go |
| `npm run user:manage` | User admin CLI; `-- create-admin --email … --name …` creates an admin without the menu |
| `npm run key:rotate` | Re-encrypt stored secrets under a new `ENCRYPTION_KEY` |
| `npm run app:backup` / `app:restore` | Application backup now / restore an archive (service stopped); see [`OPERATIONS.md`](../docs/OPERATIONS.md#backup-and-restore) |
| `npm run postman:generate` | Rebuild `NetHelper_API_Collection.postman_collection.json` from the route tables (a test fails when it's stale) |
| `npm run oui:update` | Refresh `src/data/oui.tsv` from the IEEE registry (a release step) |
| `node scripts/probe-cloud.js` | GET-only capture of a cloud integration's API for fixtures; see [`CONTRIBUTING.md`](../CONTRIBUTING.md#test-fixtures-from-real-equipment) |

## API

REST under `/api/v1` (routes in `src/routes/`). To use the Postman collection, set its `email`/`password` variables and run Login. Unauthenticated probes: `GET /health` (liveness) and `GET /health/ready` (database + Redis). Polling endpoints: [`DEVICE_POLLING_API.md`](DEVICE_POLLING_API.md).
