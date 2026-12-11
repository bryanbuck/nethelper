const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const { apiLimiter, mcpTokenLimiter, metricsTokenLimiter } = require('./middleware/rate-limit');
const { authenticateApiToken } = require('./middleware/auth.middleware');
const { requestMetrics } = require('./middleware/request-metrics');

// Import routes
// This section imports all the route modules that define the API endpoints for different functional areas.
// Each route module handles a specific domain of the application and exports Express router objects.
const authRoutes = require('./routes/auth.routes');
const deviceRoutes = require('./routes/device.routes');
const automationRoutes = require('./routes/automation.routes');
const scheduleRoutes = require('./routes/schedule.routes');
const executionRoutes = require('./routes/execution.routes');
const settingsRoutes = require('./routes/settings.routes');
const deviceApiTestRoutes = require('./routes/device-api-test.routes');
const discoveryRoutes = require('./routes/discovery.routes');
const backupRoutes = require('./routes/backup.routes');
const userRoutes = require('./routes/users.routes');
const topologyRoutes = require('./routes/topology.routes');
const alertRoutes = require('./routes/alert.routes');
const systemRoutes = require('./routes/system.routes');
const activityRoutes = require('./routes/activity.routes');
const appBackupRoutes = require('./routes/app-backup.routes');
const apiTokenRoutes = require('./routes/api-token.routes');
const checkRoutes = require('./routes/check.routes');
const reportRoutes = require('./routes/report.routes');
const aiRoutes = require('./routes/ai.routes');

// Import middleware
// This section imports custom middleware functions that will be applied to requests.
// These middleware components provide cross-cutting concerns like error handling and logging.
const errorMiddleware = require('./middleware/error.middleware');
const logger = require('./utils/logger');
const { allowedOrigins } = require('./config/cors');
const { getPrisma } = require('./config/database');
const { getRedis } = require('./config/redis');
const { withTimeout } = require('./utils/with-timeout');
const { version } = require('../package.json');

const app = express();

// Behind nginx or a load balancer, trust X-Forwarded-For so rate limiting and
// logs see the real client IP. TRUST_PROXY accepts "true", a hop count, or
// Express's named values ("loopback", a subnet list, ...).
if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY;
  app.set('trust proxy', tp === 'true' ? true : /^\d+$/.test(tp) ? Number(tp) : tp);
}

// Security middleware
// Helmet provides essential security headers to protect against common vulnerabilities like XSS,
// clickjacking, and other attacks. It sets various HTTP headers to secure the application.
app.use(helmet());

// CORS configuration
// Allowed origins come from CORS_ORIGINS / FRONTEND_URL (config/cors.js), shared with Socket.io.
app.use(cors({
  origin: allowedOrigins(),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
}));

// Compression middleware
// Enables gzip compression for response bodies to reduce bandwidth usage and improve performance.
// This middleware automatically compresses responses when the client supports it.
app.use(compression());

// Body parsing middleware
// These middleware functions parse incoming request bodies in different formats (JSON and URL-encoded).
// BODY_LIMIT (default 2mb) caps request bodies; device configs are pulled, not posted.
const bodyLimit = process.env.BODY_LIMIT || '2mb';
app.use(express.json({ limit: bodyLimit }));
app.use(express.urlencoded({ extended: true, limit: bodyLimit }));

// Request counts and latency for the System Status page (before the rate
// limiter, so 429s are counted too).
app.use(requestMetrics);

// Rate limiting
// Limits how many API requests one signed-in user (or, without a valid token,
// one client IP) can make per window (middleware/rate-limit.js).
const windowMs = Number(process.env.RATE_LIMIT_WINDOW || 15) * 60 * 1000;
app.use('/api/', apiLimiter({ windowMs, max: Number(process.env.RATE_LIMIT_MAX_REQUESTS || 300) }));

// Stricter limit on credential endpoints to slow password guessing. Only
// failed attempts count, so normal logins and token refreshes aren't throttled.
const authLimiter = rateLimit({
  windowMs,
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 10),
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many failed attempts, please try again later.' },
});
const apiPrefix = process.env.API_PREFIX || '/api/v1';
app.use(`${apiPrefix}/auth/login`, authLimiter);
app.use(`${apiPrefix}/auth/refresh`, authLimiter);
app.use(`${apiPrefix}/auth/change-password`, authLimiter);

// Request logging with enhanced auth debugging
// Custom middleware that logs all incoming requests with additional detail for authentication routes.
// This provides comprehensive request tracking including IP addresses, user agents, headers, and
// sanitized request bodies (with password redaction for security).
app.use((req, res, next) => {
  const isAuthRoute = req.path.startsWith('/api/v1/auth');

  // Detailed auth request dumps are a development aid only.
  if (isAuthRoute && process.env.NODE_ENV === 'development') {
    logger.debug('Auth route request details', {
      method: req.method,
      path: req.path,
      ip: req.ip,
      userAgent: req.get('user-agent'),
      origin: req.get('origin'),
      referer: req.get('referer'),
      contentType: req.get('content-type'),
      authorization: req.get('authorization') ? 'Bearer [TOKEN]' : 'None',
      cookies: Object.keys(req.cookies || {}),
      body: req.method === 'POST' ? {
        ...req.body,
        password: req.body?.password ? '[REDACTED]' : undefined
      } : undefined
    });
  }
  
  // Health probes arrive every few seconds; logging them would drown the rest.
  if (!req.path.startsWith('/health')) {
    // Level `http`: below the default `info` (nginx in front keeps an access
    // log); LOG_LEVEL=http shows them.
    logger.http(`${req.method} ${req.path}`, {
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
  }
  next();
});

// Health check endpoint
// Provides a simple health status endpoint that monitoring systems and load balancers can use
// to verify the application is running and responsive. Returns HTTP 200 with timestamp.
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    version,
    timestamp: new Date().toISOString(),
  });
});

// Readiness: the process is up AND its dependencies answer. Container health
// checks and load balancers use this; /health stays a cheap liveness probe.
// Reports only up/down per dependency, never connection details.
app.get('/health/ready', async (req, res) => {
  const check = async (fn) => {
    try {
      await withTimeout(fn(), 3000);
      return 'up';
    } catch {
      return 'down';
    }
  };

  const [database, redis] = await Promise.all([
    check(() => getPrisma().$queryRaw`SELECT 1`),
    check(() => getRedis().ping()),
  ]);
  const ready = database === 'up' && redis === 'up';
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'unavailable',
    version,
    checks: { database, redis },
    timestamp: new Date().toISOString(),
  });
});

// API routes
// Mounts all the imported route modules under the configured API prefix (default: /api/v1).
// This creates the main API structure with endpoints for authentication, device management,
// automation workflows, scheduling, and execution history.
app.use(`${apiPrefix}/auth`, authRoutes);
app.use(`${apiPrefix}/devices`, deviceRoutes);
app.use(`${apiPrefix}/automations`, automationRoutes);
app.use(`${apiPrefix}/schedules`, scheduleRoutes);
app.use(`${apiPrefix}/executions`, executionRoutes);
app.use(`${apiPrefix}/settings`, settingsRoutes);
app.use(`${apiPrefix}/device-api`, deviceApiTestRoutes);
app.use(`${apiPrefix}/discovery`, discoveryRoutes);
app.use(`${apiPrefix}/backups`, backupRoutes);
app.use(`${apiPrefix}/users`, userRoutes);
app.use(`${apiPrefix}/topology`, topologyRoutes);
app.use(`${apiPrefix}/alerts`, alertRoutes);
app.use(`${apiPrefix}/system`, systemRoutes);
app.use(`${apiPrefix}/activity`, activityRoutes);
app.use(`${apiPrefix}/app-backups`, appBackupRoutes);
app.use(`${apiPrefix}/api-tokens`, apiTokenRoutes);
app.use(`${apiPrefix}/checks`, checkRoutes);
app.use(`${apiPrefix}/reports`, reportRoutes);
app.use(`${apiPrefix}/ai`, aiRoutes);

// MCP server (ROADMAP item 25): read-only AI tools for the user's own LLM
// client, signed in with an API token (never a JWT). Failed sign-ins are
// limited per IP like logins; signed-in requests per token.
if (process.env.MCP_ENABLED !== 'false') {
  const mcpServer = require('./services/ai/mcp-server'); // eslint-disable-line global-require
  const mcpAuthLimiter = rateLimit({
    windowMs,
    max: Number(process.env.AUTH_RATE_LIMIT_MAX || 10),
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => res.statusCode !== 401,
    standardHeaders: true,
    legacyHeaders: false,
    message: { jsonrpc: '2.0', error: { code: -32000, message: 'Too many failed sign-ins, please try again later.' }, id: null },
  });
  app.post(
    '/mcp',
    mcpAuthLimiter,
    authenticateApiToken,
    mcpTokenLimiter({ windowMs: 60 * 1000, max: Number(process.env.MCP_RATE_LIMIT_MAX || 120) }),
    mcpServer.handlePost,
  );
  app.get('/mcp', mcpServer.handleUnsupported);
  app.delete('/mcp', mcpServer.handleUnsupported);
}

// Metrics for monitoring tools (ROADMAP item 27): Prometheus text, the
// inventory for Zabbix discovery and a Nagios check, signed in with an API
// token that has the metrics data class, once an admin has turned metrics
// export on (Settings -> Monitoring; 404 until then). Failed sign-ins are
// limited per IP like logins; requests per token (scrape + inventory share a
// budget, checks have their own: Nagios runs one per device).
if (process.env.METRICS_ENABLED !== 'false') {
  const metricsHttp = require('./services/metrics/http'); // eslint-disable-line global-require
  const metricsAuthLimiter = rateLimit({
    windowMs,
    max: Number(process.env.AUTH_RATE_LIMIT_MAX || 10),
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => res.statusCode !== 401,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Too many failed sign-ins, please try again later.' },
  });
  const metricsAccess = [metricsAuthLimiter, metricsHttp.requireMetricsEnabled, authenticateApiToken, metricsHttp.requireMetricsClass];
  const scrapeLimiter = metricsTokenLimiter({
    windowMs: 60 * 1000, max: Number(process.env.METRICS_RATE_LIMIT_MAX || 30), what: 'metrics requests',
  });
  const checkLimiter = metricsTokenLimiter({
    windowMs: 60 * 1000, max: Number(process.env.METRICS_CHECK_RATE_LIMIT_MAX || 600), what: 'checks',
  });
  app.get('/metrics', ...metricsAccess, scrapeLimiter, metricsHttp.handleScrape);
  app.get('/metrics/inventory', ...metricsAccess, scrapeLimiter, metricsHttp.handleInventory);
  app.get('/metrics/check', ...metricsAccess, checkLimiter, metricsHttp.handleCheck);
  app.all(['/metrics', '/metrics/inventory', '/metrics/check'], metricsHttp.handleUnsupported);
}

// 404 handler
// Catch-all middleware that handles requests to undefined routes by returning a standardized
// 404 Not Found response with consistent error formatting.
app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: 'The requested resource does not exist',
  });
});

// Error handling middleware (must be last)
// Global error handler that processes all unhandled errors and exceptions from the application.
// Must be defined last to catch errors from all preceding middleware and routes.
app.use(errorMiddleware);

module.exports = app;
