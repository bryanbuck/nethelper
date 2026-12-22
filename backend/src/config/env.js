/**
 * Startup environment validation.
 *
 * Runs before anything else in server.js. Missing required variables are
 * fatal in every environment. Weak or placeholder secrets are fatal in
 * production and a warning elsewhere, so a dev box with a sample .env still
 * starts. Validated values (including defaults) are written back to
 * process.env, so the rest of the code keeps reading process.env as before.
 */
const Joi = require('joi');

// Values copied from .env.example or old code defaults. A deployment that
// still has one of these is running with a publicly known secret.
const PLACEHOLDER_SECRETS = new Set([
  'your-super-secret-jwt-key',
  'your-super-secret-refresh-key',
  'your-super-secret-encryption-key-minimum-32-characters',
  'default-key-change-this-in-production-for-security',
  'change-me',
  'changeme',
]);

const MIN_SECRET_LENGTH = 32;

// winston's npm levels (LOG_LEVEL and the per-area levels below).
const LOG_LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
// utils/debug-logger.js ServiceCategory, the areas SERVICE_LOG_LEVELS and
// DEBUG_SERVICES name (kept here so validation loads before any logger;
// tests/unit/env.test.js checks the two agree).
const LOG_AREAS = ['AUTH', 'ARUBA_CENTRAL', 'DEVICE', 'AUTOMATION', 'NOTIFICATION', 'DATABASE', 'WEBSOCKET', 'API', 'MIDDLEWARE', 'JOBS', 'REDIS'];

const listItems = (value) => String(value).split(',').map((s) => s.trim()).filter(Boolean);

/** DEBUG_SERVICES: comma-separated areas (case ignored, as debug-logger.js reads them). */
function logAreaList(value, helpers) {
  const unknown = listItems(value).filter((area) => !LOG_AREAS.includes(area.toUpperCase()));
  if (unknown.length) return helpers.message(`{{#label}} names unknown areas (${unknown.join(', ')}); known: ${LOG_AREAS.join(', ')}`);
  return value;
}

/** SERVICE_LOG_LEVELS: comma-separated AREA:level pairs. */
function logAreaLevels(value, helpers) {
  for (const item of listItems(value)) {
    const [area, level, extra] = item.split(':').map((s) => s.trim());
    if (!area || !level || extra !== undefined) return helpers.message(`{{#label}} entry "${item}" is not AREA:level`);
    if (!LOG_AREAS.includes(area.toUpperCase())) return helpers.message(`{{#label}} names an unknown area (${area}); known: ${LOG_AREAS.join(', ')}`);
    if (!LOG_LEVELS.includes(level.toLowerCase())) return helpers.message(`{{#label}} gives ${area} an unknown level (${level}); levels: ${LOG_LEVELS.join(', ')}`);
  }
  return value;
}
const SECRET_KEYS = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY'];

const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().port().default(3000),
  BIND_ADDRESS: Joi.string().default('0.0.0.0'),
  API_PREFIX: Joi.string().default('/api/v1'),

  DATABASE_URL: Joi.string().required(),
  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().port().default(6379),
  REDIS_PASSWORD: Joi.string().allow('').optional(),

  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_EXPIRES_IN: Joi.string().default('1h'),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),
  ENCRYPTION_KEY: Joi.string().required(),

  // Comma-separated list of allowed browser origins (see config/cors.js).
  CORS_ORIGINS: Joi.string().allow('').default(''),
  FRONTEND_URL: Joi.string().allow('').optional(),
  // Express "trust proxy" setting; set when running behind nginx/a load balancer.
  TRUST_PROXY: Joi.string().allow('').default(''),
  BODY_LIMIT: Joi.string().default('2mb'),

  RATE_LIMIT_WINDOW: Joi.number().integer().min(1).default(15),
  RATE_LIMIT_MAX_REQUESTS: Joi.number().integer().min(1).default(1000),
  AUTH_RATE_LIMIT_MAX: Joi.number().integer().min(1).default(10),
  // The MCP endpoint (/mcp) for the user's own LLM client: on/off, and
  // requests per minute per API token.
  MCP_ENABLED: Joi.string().valid('true', 'false').default('true'),
  MCP_RATE_LIMIT_MAX: Joi.number().integer().min(1).default(120),
  // Metrics for monitoring tools (/metrics, /metrics/inventory, /metrics/check):
  // false = hard off (an admin also has to turn it on in Settings -> Monitoring),
  // scrapes/inventory reads and checks per minute per API token, and how long a
  // built scrape is reused.
  METRICS_ENABLED: Joi.string().valid('true', 'false').default('true'),
  METRICS_RATE_LIMIT_MAX: Joi.number().integer().min(1).default(30),
  METRICS_CHECK_RATE_LIMIT_MAX: Joi.number().integer().min(1).default(600),
  METRICS_CACHE_SECONDS: Joi.number().integer().min(0).max(300).default(15),

  LOG_LEVEL: Joi.string().valid(...LOG_LEVELS).default('info'),
  // Per-area log levels (ARUBA_CENTRAL:debug,AUTH:warn) and the areas logged at all (empty: every area).
  SERVICE_LOG_LEVELS: Joi.string().allow('').custom(logAreaLevels).default(''),
  DEBUG_SERVICES: Joi.string().allow('').custom(logAreaList).default(''),
  // File logging (utils/log-transports.js), off by default: logs go to stdout,
  // where journald or Docker's logging driver keeps and rotates them.
  LOG_FILES: Joi.string().valid('true', 'false').default('false'),
  LOG_DIR: Joi.string().optional(),

  // Where config backups live. Defaults are under backend/storage/.
  BACKUP_STORAGE_PATH: Joi.string().optional(),
  BACKUP_GIT_REPO_PATH: Joi.string().optional(),
  APP_BACKUP_PATH: Joi.string().optional(),
  APP_BACKUP_TIMEOUT_MS: Joi.number().integer().min(10000).optional(),
  // Git mirror over SSH: where the remote's host key is remembered.
  BACKUP_GIT_KNOWN_HOSTS: Joi.string().optional(),
  // Milliseconds one git command of the mirror may take.
  BACKUP_GIT_TIMEOUT_MS: Joi.number().integer().min(1000).default(60000),

  // Live port/PoE state (services/live/). Intervals in milliseconds.
  LIVE_MONITOR_ENABLED: Joi.string().valid('true', 'false').default('true'),
  LIVE_STATE_POLL_INTERVAL: Joi.number().integer().min(10000).default(60000),
  // Full re-read for push devices. Also keeps the device's REST session from
  // idling out (an open AOS-CX notification socket does not), so keep it
  // below the switch's session idle timeout.
  LIVE_RESYNC_INTERVAL: Joi.number().integer().min(60000).default(600000),
  // Planned session + stream recycle (AOS-CX has a 480-minute absolute session limit).
  LIVE_SESSION_MAX_AGE: Joi.number().integer().min(600000).default(21600000),
  LIVE_VIEW_POLL_INTERVAL: Joi.number().integer().min(5000).default(15000),
  LIVE_MAX_CONNECTIONS: Joi.number().integer().min(1).default(200),
  // Milliseconds an AOS-CX REST request may take before it fails.
  CX_REST_TIMEOUT: Joi.number().integer().min(1000).default(30000),
  DEVICE_EVENT_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
  ALERT_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  EXECUTION_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  // Daily housekeeping (services/housekeeping.service.js): failed backup rows and discovery scans.
  BACKUP_FAILED_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  DISCOVERY_SCAN_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  // false = Docker's bridge network (set by deploy/docker-compose.yml): discovery
  // can't see the server's own subnets, so a scan must name them.
  HOST_NETWORK: Joi.boolean().default(true),
  // Milliseconds one nmap run of a discovery scan may take.
  DISCOVERY_SCAN_TIMEOUT: Joi.number().integer().min(10000).default(300000),
  // Direct device sessions: the SSH CLI transport and Junos NETCONF (timeouts in milliseconds, both transports).
  SSH_PORT: Joi.number().port().default(22),
  NETCONF_PORT: Joi.number().port().default(830),
  SSH_CONNECT_TIMEOUT: Joi.number().integer().min(1000).default(15000),
  SSH_COMMAND_TIMEOUT: Joi.number().integer().min(1000).default(45000),
  AUDIT_TOOL_CALL_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  CHECK_EVENT_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  // A database query at least this long (ms) counts as slow on System Status.
  SLOW_QUERY_MS: Joi.number().integer().min(1).default(500),
  // System Status page sample interval (milliseconds; the last hour is kept in memory).
  SYSTEM_SAMPLE_INTERVAL_MS: Joi.number().integer().min(1000).default(5000),
  // NetHelper's own conditions as alerts: stalled or slow jobs, disk, load (services/health-watch.service.js).
  HEALTH_WATCH_ENABLED: Joi.string().valid('true', 'false').default('true'),
  // Short-lived sessions (REST, NETCONF, SSH) open on one device at a time, and how
  // long one waits for a slot before going ahead anyway (utils/device-gate.js).
  DEVICE_SESSION_LIMIT: Joi.number().integer().min(1).max(16).default(2),
  DEVICE_SESSION_MAX_WAIT_MS: Joi.number().integer().min(1000).default(120000),
  DEVICE_API_STATUS_MIN_INTERVAL_MS: Joi.number().integer().min(0).default(60000),
  // ICMP monitoring (services/ping-monitor.service.js): interval in milliseconds,
  // the reply timeout in seconds (each ping), devices pinged at once, and
  // consecutive failed sweeps before a device is offline.
  PING_MONITOR_ENABLED: Joi.string().valid('true', 'false').default('true'),
  PING_MONITOR_INTERVAL: Joi.number().integer().min(5000).default(60000),
  PING_MONITOR_TIMEOUT: Joi.number().integer().min(1).max(30).default(2),
  PING_MONITOR_BATCH_SIZE: Joi.number().integer().min(1).max(500).default(20),
  PING_MONITOR_FAILURE_THRESHOLD: Joi.number().integer().min(1).max(20).default(3),
  // A ping sweep that would outlast its interval loosens its own rules (services/ping-sweep-plan.js),
  // up to this many pings at once on the loosest (unset: twice PING_MONITOR_BATCH_SIZE).
  PING_MONITOR_ADAPTIVE: Joi.string().valid('true', 'false').default('true'),
  PING_MONITOR_MAX_CONCURRENCY: Joi.number().integer().min(1),
  // Hourly ping rows per device (ping-rollup.service.js), deleted by housekeeping after this.
  // Bounded on purpose: NetHelper keeps no long-term history (MULTI_VENDOR_ROADMAP.md §8l).
  PING_HISTORY_RETENTION_DAYS: Joi.number().integer().min(1).max(400).default(90),
  // Hourly cloud API call and job-run rows (system-rollup.service.js) for System Status trends.
  SYSTEM_HISTORY_RETENTION_DAYS: Joi.number().integer().min(1).max(400).default(90),
  // Daily seconds per displayed status and device (reports/status-recorder.service.js) for Reports.
  STATUS_HISTORY_ENABLED: Joi.string().valid('true', 'false').default('true'),
  STATUS_HISTORY_RETENTION_DAYS: Joi.number().integer().min(31).max(800).default(400),
  // Daily anonymous check of the public release list (services/update-check.service.js).
  UPDATE_CHECK_ENABLED: Joi.string().valid('true', 'false').default('true'),

  // Scheduled cloud sync and the lighter cloud status refresh (jobs/device-sync.job.js). Milliseconds.
  CLOUD_SYNC_ENABLED: Joi.string().valid('true', 'false').default('true'),
  CLOUD_SYNC_INTERVAL: Joi.number().integer().min(300000).default(3600000),
  CLOUD_STATUS_ENABLED: Joi.string().valid('true', 'false').default('true'),
  CLOUD_STATUS_INTERVAL: Joi.number().integer().min(60000).default(300000),
  CLOUD_ALARMS_ENABLED: Joi.string().valid('true', 'false').default('true'),
  CLOUD_ALARM_INTERVAL: Joi.number().integer().min(60000).default(300000),
  CLOUD_ALARM_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
  // Push streams from clouds that offer one (Mist WebSocket; services/cloud/).
  CLOUD_STREAM_ENABLED: Joi.string().valid('true', 'false').default('true'),
  // Legacy: one Aruba Central integration from the environment, used while no
  // cloud integration exists (cloud-provider-factory.js envArubaIntegration).
  ARUBA_CENTRAL_BASE_URL: Joi.string().uri({ scheme: ['https', 'http'] }).allow('').optional(),
  ARUBA_CENTRAL_CLIENT_ID: Joi.string().allow('').optional(),
  ARUBA_CENTRAL_CLIENT_SECRET: Joi.string().allow('').optional(),
  ARUBA_CENTRAL_WORKSPACE_ID: Joi.string().allow('').optional(),

  // Alert notifications by email (services/notification.service.js). Only
  // SMTP_HOST is required; SMTP_USER/SMTP_PASS for a server that needs a login.
  SMTP_HOST: Joi.string().allow('').optional(),
  SMTP_PORT: Joi.number().port().empty('').optional(),
  SMTP_SECURE: Joi.string().valid('true', 'false', '').optional(),
  SMTP_USER: Joi.string().allow('').optional(),
  SMTP_PASS: Joi.string().allow('').optional(),
  SMTP_FROM: Joi.string().allow('').optional(),
  // The web UI's public address, for links in notifications (else the first CORS_ORIGINS entry).
  APP_BASE_URL: Joi.string().uri({ scheme: ['http', 'https'] }).allow('').optional(),

  // Network Map neighbor collection (services/topology/). Interval in milliseconds.
  TOPOLOGY_ENABLED: Joi.string().valid('true', 'false').default('true'),
  TOPOLOGY_INTERVAL: Joi.number().integer().min(300000).default(21600000),
  TOPOLOGY_CONCURRENCY: Joi.number().integer().min(1).max(32).default(4),
  TOPOLOGY_CHANGE_RETENTION_DAYS: Joi.number().integer().min(1).default(90),

  // Port Identity: wired clients on switch ports (services/ports/). Interval in
  // milliseconds; a client is unconfirmed after MISS_LIMIT reads leave it out
  // and gone after twice that.
  PORT_CLIENTS_ENABLED: Joi.string().valid('true', 'false').default('true'),
  PORT_CLIENT_INTERVAL: Joi.number().integer().min(300000).default(1800000),
  PORT_CLIENT_CONCURRENCY: Joi.number().integer().min(1).max(32).default(4),
  PORT_CLIENT_MISS_LIMIT: Joi.number().integer().min(1).max(10).default(2),
  PORT_CLIENT_RETENTION_DAYS: Joi.number().integer().min(1).default(30),

  // Service checks (services/checks/): how often the sweep looks for due
  // checks (ms) and how many checks run at once.
  CHECKS_ENABLED: Joi.string().valid('true', 'false').default('true'),
  CHECK_SWEEP_INTERVAL: Joi.number().integer().min(5000).max(60000).default(15000),
  CHECK_CONCURRENCY: Joi.number().integer().min(1).max(64).default(10),
});

function secretProblems(env) {
  const problems = [];
  for (const key of SECRET_KEYS) {
    const value = env[key];
    if (!value) continue; // already reported as missing by Joi
    if (PLACEHOLDER_SECRETS.has(value) || /^your-/i.test(value)) {
      problems.push(`${key} is a placeholder value from the example config`);
    } else if (value.length < MIN_SECRET_LENGTH) {
      problems.push(`${key} is shorter than ${MIN_SECRET_LENGTH} characters`);
    }
  }
  if (env.JWT_SECRET && env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
    problems.push('JWT_SECRET and JWT_REFRESH_SECRET must be different');
  }
  return problems;
}

/**
 * Validate process.env. Returns the list of non-fatal warnings; throws on a
 * fatal problem so the caller decides how to exit.
 */
function validateEnv(env = process.env) {
  const { error, value } = schema.validate(env, {
    allowUnknown: true,
    abortEarly: false,
    convert: true,
  });

  if (error) {
    const details = error.details.map((d) => d.message).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const problems = secretProblems(value);
  if (problems.length && value.NODE_ENV === 'production') {
    throw new Error(`Insecure secrets for production: ${problems.join('; ')}`);
  }

  // Write validated values (and defaults) back so existing process.env reads see them.
  for (const key of Object.keys(schema.describe().keys)) {
    if (value[key] !== undefined) env[key] = String(value[key]);
  }

  return problems;
}

module.exports = { validateEnv, secretProblems, PLACEHOLDER_SECRETS, LOG_AREAS };
