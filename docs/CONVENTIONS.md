# Code conventions

Rules the code depends on that aren't obvious from reading one file. Workflow is in [`CONTRIBUTING.md`](../CONTRIBUTING.md); architecture in [`MULTI_VENDOR_ROADMAP.md`](MULTI_VENDOR_ROADMAP.md).

## Devices and transports

- **Branch on `platform`/`vendor`, never on model strings.** `utils/device-platform.js` is field-first; its model regexes are only a fallback for legacy rows.
- **Route every device operation through `resolveTransport(device, operation)`** (`utils/transport-router.js`). New platforms go in `TRANSPORT_MATRIX` in `constants/vendors.js`, and `frontend/src/models/vendors.js` mirrors that file (parity-tested).
- **Two device classes.** A watched device (`type: endpoint`) is only pinged: `resolveTransport` returns nothing for it. Code that handles "every device" decides which class it means (filter by type in the query, or throw `CapabilityError`).
- **Cloud-managed devices route to their cloud.** The exceptions are read-only local reads over a device API (AOS-CX REST, Junos NETCONF) and two per-device SSH opt-ins, both off by default: Port Identity's client reads (`sshClientReads`) and the config backup (`sshConfigBackup`). Never write to a cloud-managed device directly, and never SSH one otherwise.
- **Nothing writes configuration** to devices or clouds yet. `CapabilityError` is the honest answer when a plane can't do something: surface it, don't fake a result.
- **Direct sessions go through the device gate** (`utils/device-gate.js`): open them with `devicePollerService.withCxSession`, `JunosAPI.withSession` or `sshDeviceService.runCommands`, and never call one from inside another for the same device. Fleet loops use `utils/pool.js` `mapPool`, never `Promise.all` over every device.
- **A connection test contacts the device.** Never report success without it (`connection-test.service.js`).
- **Displayed status is `effectiveStatus()`** (`utils/device-status.js`, mirrored in `frontend/src/models/Device.js`). Never re-derive it inline. A direct device with no ping result is `unknown`: its `cloudStatus` is only the column's default, so a query feeding it must select `managementMode`.
- **Serials are optional** (NULL, never `''`). Anything stored per device on disk uses `deviceStorageKey(device)`.
- **A new model with a `deviceId`** (or JSON holding device ids) is re-pointed in `device-merge.service.js` `merge()`, or merging orphans it.
- **Port lists sort with `comparePorts`** (`backend/src/utils/port-order.js`, mirrored by `frontend/src/utils/port-order.js`, parity-tested): device order, Junos media types by number, Cisco types kept apart, LAGs then logical interfaces last. Never `localeCompare` port names.
- **CLI output is cleaned per platform** before parsing or storing: AOS-S draws a VT100 screen (`cleanTerminal()`, `stripEcho()`), Cisco IOS configs go through `cleanIosConfig()`, and Junos and IOS reads are checked for a login that can't see the config (`assertJunosConfigReadable`, `assertIosConfigReadable`). Hardware facts: [`hardware/`](hardware/).

## Events, alerts, automations

- **Record device events through `device-events.service.js`**, never `prisma.deviceEvent.create`. Events are raw: anything acting on them applies its own settle time.
- **Alerts are conditions.** Report them with `alertService.raise`/`clear` where the condition is detected; never create `Alert` rows. Callers that report every check pass `{ bump: false }`. New rules go in `constants/alert-rules.js` and `frontend/src/models/alerts.js`. Clear a device's offline rules only after its new status is saved: `clear()` also ends its acknowledgement when it is no longer displayed offline.
- **Automation schedules live in the graph.** Never write `Schedule` rows; a route that writes an automation calls the schedule service's `sync()`.
- **Cron expressions go through `utils/cron.js` `parseCron()`** before they are saved and before they reach a Bull `repeat`: Bull times jobs with its own older `cron-parser`, which refuses some of what ours accepts (`H`, `@weekdays`) and has no size limit.
- **A runnable automation node** is added to `services/automation/nodes.js` and `frontend/src/models/automation-nodes.js` together. An unknown node fails validation; never let one pretend to run.
- **A new alert rule or device event needs a guide** in `constants/event-guides.js`: what it means and what to check, in plain words. Say only what was observed ("got no answer to ping"), never a cause NetHelper can't see, and link vendor documentation instead of copying it. A test fails for an alert rule without one.

## Data and secrets

- **Secrets are field-encrypted** (`utils/encryption.js`) and returned masked. A new stored secret is also added to `scripts/rotate-encryption-key.js`. A masked value keeps the stored secret only while its destination host is unchanged (`utils/url-destination.js`).
- **API tokens (`nh_…`) are for the MCP and metrics endpoints only.** `authenticate` refuses them on the REST API, where they would bypass the token's data classes and device scope; `/mcp` and `/metrics/*` use `authenticateApiToken`, and `/metrics/*` also needs the `metrics` class. Only the token's SHA-256 is stored, and the token is returned once.
- **AI tools** (`backend/src/services/ai/tools/`) are read-only and declare a data class and a minimum role. Every query filters by `ctx.scope` (a device outside it is "not found"), lists are capped, and nothing returns a credential. Config content goes through `utils/config-scrub.js`, which refuses what it has no rules for. A new tool goes in the tool table of `docs/MCP.md`, and a prompt (`services/ai/prompts.js`) names only tools the caller can use.
- **Availability has one definition**: time online ÷ (time online + time offline), by the displayed status, from `DeviceDay`. A page or report showing availability reads it through `services/reports/`; never compute another. Devices offline for the whole period are left out of fleet figures and listed apart, and the report says how many. Reports carry no config text and no client identities, since every role reads them (`docs/MULTI_VENDOR_ROADMAP.md` §8m).
- **NetHelper keeps no time series.** Metrics are current values that monitoring tools read from `/metrics`, `/metrics/inventory` and `/metrics/check` (`services/metrics/`) and store themselves: no per-port or per-client counter history, no SNMP, no user-defined items or thresholds (a check mirrors NetHelper's alert rules). Metrics export is off until an admin turns it on (Settings → Monitoring): a new endpoint under `/metrics` goes behind `requireMetricsEnabled` like the others. A new metric is low-cardinality (per device at most, never per client or MAC), filtered by the token's device scope, and NetHelper's own health stays admin-only. The one exception is bounded per-device history of figures NetHelper already computes: hourly ping rollups (`services/ping-rollup.service.js`, one row per device per hour, never per port, deleted after `PING_HISTORY_RETENTION_DAYS`) and daily status totals (`services/reports/status-recorder.service.js`, one row per device per day, `STATUS_HISTORY_RETENTION_DAYS`). A new history follows the same shape: tallied in memory, written by adding to the hour's row, bounded retention pruned in batches (`docs/MULTI_VENDOR_ROADMAP.md` §8l).
- **Judge each device by its own checks.** Never infer a device's state from an upstream device (a switch that stops answering ping may still forward packets), and don't build dependency suppression or escalation chains: NetHelper is not an alerting platform, and those belong to the monitoring tool it feeds.
- **AI steps inform, the graph decides.** A step that calls a model (`services/ai/analyze.js`) returns data for later steps (`{{steps.<name>.<field>}}`, Step Output conditions) and never picks an action, recipient or URL; anything severity-like is clamped by the step's config. It reads only through the tool registry with the Settings → AI access, every call goes through `services/ai/usage.js` `gate()` (kill switch, budgets, hourly cap, concurrency) and is recorded with `record()`. Run history keeps the answer and the names of the sections sent, never the data sent: run history is readable by viewers.
- **Audit with `services/audit.service.js` `record()`**, never `auditLog.create` directly. It never throws, and `changes` never carries a secret.
- **Never `prisma.user.delete`.** Use `deleteUserPreservingData` (`services/user-lifecycle.js`); a model with a required creator relation goes in its `OWNED_MODELS`.
- **Email addresses** are stored trimmed and lowercased (`utils/email.js`), never through validator's `normalizeEmail()`.
- **Migrations that rename an enum or column** need hand-written SQL (Prisma's diff drops and recreates). An index is added only with a measurement on a seeded database. Large deletes go in batches; a list of ids goes to raw SQL as one array parameter.
- **Cloud lists that feed sync fail rather than truncate** at a page guard: a short inventory would release devices. Provider HTTP calls go through `sendRateLimited`.
- **New environment variables** go in the Joi schema in `config/env.js`, `.env.example`, `docs/CONFIGURATION.md`, and the Compose `environment:` block if Docker users need them.

## API and real-time

- **Every mutating route has an `authorize(...)` guard**; a route on the caller's own records open to every role goes in the role-gates test's `SELF_SERVICE` list. Run `npm run postman:generate` after any route change; a new router also goes in `scripts/generate-postman.js`.
- **Status broadcasts go through `utils/status-broadcast.js` `send()`**, never `io.emit`.
- **CORS origins come from `config/cors.js`**; never hardcode hosts.
- **Logging**: `info` is for run summaries, state changes and problems; anything per sweep, session, cloud request or API call logs at `debug`. Never log secrets or account identifiers.

## Frontend

- **Feature pattern**: a singleton service (`services/*.service.js`, errors through `handleApiError`) → a Pinia store → a view. Pages that need the whole inventory call `devicesStore.ensureAllDevices()`; the device page reads its row by id.
- **No fabricated data**: charts and stats come from the API.
- **Status bar, not toasts** (`stores/notifications.js`): `showSuccess`/`showInfo` flash; errors, warnings and results of background work the user started are kept in the history.
- **Theme tokens, not hex**: `rgb(var(--v-theme-surface))` and friends; primary and warning as text use `--v-theme-primary-text` / `--v-theme-warning-text`.
- **Phone layout** (below 600 px): wide tables pass their headers through `usePhoneColumns`; dialogs 600 px or wider are fullscreen on a phone; fixed widths go in a class with a phone override.
- **Unit tests make no network requests** (`tests/setup/no-network.js` fails them): stub the service or store.
