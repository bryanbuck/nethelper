# Contributing to NetHelper

Thanks for helping. This page covers the workflow. Read it, and the code conventions in [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md), before a change of any size; the architecture is in [`docs/MULTI_VENDOR_ROADMAP.md`](docs/MULTI_VENDOR_ROADMAP.md).

## Setup

"Developing" in [`README.md`](README.md#developing) gets both tiers running (Node 22, PostgreSQL 15+, Redis 7+). Tests need neither the database nor Redis: Prisma, Redis, and every device transport are mocked.

## Workflow

1. Branch from `master` (`fix/…`, `feat/…`, `chore/…`).
2. Develop the backend and frontend together: they share an API and WebSocket contract, and several tests check that the two tiers agree.
3. Before pushing, run `npm run ci` in `backend/` (lint + Jest) and in `frontend/` (lint + Vitest + production build). If you changed a shell script under `deploy/` or `backend/docker-entrypoint.sh`, also run `shellcheck` on it (CI does).
4. Open a pull request against `master` and fill in the checklist. CI runs the same `npm run ci` in both tiers, and a PR merges only when it is green and has been reviewed.

A separate **E2E** workflow (not a required check) installs NetHelper with `deploy/install.sh` and runs the browser smoke test in [`e2e/`](e2e/README.md) against it. A change to the sign-in page, the Add Device dialog, the device page's Back Up Now or History tab, or App Backup's Run now may need the test updated; it can run against a local stack too.

## Things CI enforces

- Every mutating route has an `authorize(...)` guard, and no static path is shadowed by a `/:param` route (`backend/tests/api/role-gates.test.js`).
- The Postman collection matches the routes and carries no credential. Run `npm run postman:generate` after any route change.
- The frontend mirrors of backend constants (vendors, device status, automation nodes, alert rules, activity categories, Port Identity and watched-device values, and more) stay in sync (the parity specs in `frontend/tests/unit/`).

## Things review checks

- Docs updated as described in [Keeping docs current](#keeping-docs-current).
- No secrets, real device configurations, or unanonymized captures. Fixtures marked live are anonymized real captures; new ones must be too.
- No fabricated data in the UI: charts and stats come from the API.
- A new Prisma migration sorts after every migration already on `master` when the branch merges: Prisma applies them in name order, and releases must too. A branch that waited while `master` gained newer migrations re-dates its own before merging.

## Test fixtures from real equipment

Fixtures under `backend/tests/fixtures/` are spec-derived unless their folder ends in `-live` (see its [README](backend/tests/fixtures/README.md)). To capture a cloud's replies, run `node scripts/probe-cloud.js --integration <id|name> --out <dir>` from `backend/` (GET requests only; `--get <path>` for any path, `--stream <channel>` to record the Mist WebSocket). Put `--out` **outside the repository**: each reply is written as `<name>.json` with secrets fingerprinted and as `<name>.anon.json` with serials, MACs, names and addresses replaced too. Only `.anon.json` files may become fixtures, and only after you have read them. Device CLI and REST captures are anonymized by hand the same way.

## Keeping docs current

Update the docs in the same pull request as the change; when new work replaces old behavior, the old description goes.

| If you change… | Update… |
|---|---|
| Something a user or operator sees | `CHANGELOG.md`, under `[Unreleased]`, linking the issue |
| An environment variable | its Joi schema in `backend/src/config/env.js`, `backend/.env.example`, `docs/CONFIGURATION.md`, and, if Docker users need it, the backend's `environment:` in `deploy/docker-compose.yml` plus `deploy/.env.example` |
| A service, cloud provider, or transport | its entry in `docs/ROADMAP_AND_TODO.md`, plus `docs/MULTI_VENDOR_ROADMAP.md` if the architecture changes |
| A roadmap item's status (started, shipped, deferred) | its status line in `docs/ROADMAP_AND_TODO.md`, with an absolute date |
| Installing: the installer, Dockerfiles, Compose, systemd, nginx | `docs/INSTALL.md`, and the short version in `README.md` "Install". Keep the proxy blocks of the two nginx configs in sync |
| Backup and restore, upgrading, key rotation, server-side user management | `docs/OPERATIONS.md` |
| The look of the Devices page, a device's Live tab, the Network Map or the automation builder | the README screenshots in `docs/images/`, taken from a throwaway install with made-up devices, never a real network |
| The rights NetHelper needs on a device, or the first-run steps | `docs/GETTING_STARTED.md` (the only copy of the device-account table) |
| What NetHelper supports, what was tested on real equipment, or a known limitation | `docs/SUPPORT.md` (the only record of what ran on real equipment) |
| A rule other code must follow | `docs/CONVENTIONS.md` |
| An AI tool or MCP prompt (`backend/src/services/ai/`) | the tool table in `docs/MCP.md` |
| Something you learned on real hardware | `docs/hardware/` |

And three rules:

- `docs/MULTI_VENDOR_ROADMAP.md` is authoritative for the architecture. If your change contradicts it, update it in the same pull request.
- When a change supersedes older behavior, fix or delete the text that describes the old behavior. Don't add the new description next to it.
- Don't commit point-in-time docs (one-off plans, summaries, task notes). Move whatever is still true into the docs above. Git history keeps the rest.

## Releasing

1. Set the new version everywhere it appears: `VERSION`, `version` in both `package.json` files (and their lockfiles, with `npm version <v> --no-git-tag-version` in each tier), the `NETHELPER_VERSION` defaults in `deploy/docker-compose.yml`, `ARG VITE_APP_VERSION` in `frontend/Dockerfile`, and the release download blocks in `README.md` and `docs/INSTALL.md`. `backend/tests/unit/release-version.test.js` fails if one is missed.
2. Refresh the MAC vendor table from IEEE: `cd backend && npm run oui:update`, then commit `backend/src/data/oui.tsv` if it changed (the diff is the new assignments).
3. Move the `[Unreleased]` entries in `CHANGELOG.md` under a dated heading for the version: `## [<version>] — <YYYY-MM-DD>`.
4. Merge to `master`, then tag and push the tag: `git tag v<version> && git push origin v<version>`.
5. Rebase each branch listed under "Branches in flight" in [`docs/ROADMAP_AND_TODO.md`](docs/ROADMAP_AND_TODO.md) onto the new tag and rerun `npm run ci` in both tiers, and merge any branch that line says goes in right after this release before other work adds migrations.

The tag runs `.github/workflows/release.yml`. It checks that the tag matches `VERSION`, publishes the backend and frontend images to GHCR, and creates a GitHub release with `nethelper-<version>.tar.gz` (the source plus a prebuilt `frontend/dist`) and its checksum, using the version's `CHANGELOG.md` section as the notes. A version with a suffix (`-beta.2`) is marked as a pre-release and doesn't move the `latest` image tag. To try the workflow without publishing, run it by hand from the Actions tab: it builds everything and keeps the tarball as a workflow artifact.

## Security issues

Don't open a public issue. See [`SECURITY.md`](SECURITY.md).
