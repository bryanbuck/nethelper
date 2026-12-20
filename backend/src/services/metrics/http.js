/**
 * GET /metrics (mounted in app.js behind authenticateApiToken): the scrape
 * endpoint for monitoring tools. See metrics.service.js for what it returns.
 */
const logger = require('../../utils/logger');
const metricsService = require('./metrics.service');
const { CONTENT_TYPE } = require('../../utils/prom-format');

/**
 * Only tokens with the metrics class pass. req.apiToken is the token's
 * effective access (api-token.service verify(): role, dataClasses, deviceScope).
 */
function requireMetricsClass(req, res, next) {
  const access = req.apiToken;
  if (!access?.dataClasses?.includes('metrics')) {
    return res.status(403).json({ success: false, error: 'This API token does not have the metrics data class' });
  }
  req.metricsAccess = { role: access.role, deviceScope: access.deviceScope ?? null };
  return next();
}

async function handleScrape(req, res) {
  try {
    const text = await metricsService.render(req.metricsAccess);
    // Set directly: res.set() would reorder the parameters.
    res.setHeader('Content-Type', CONTENT_TYPE);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).end(text);
  } catch (error) {
    logger.error('Metrics scrape failed', { message: error.message });
    res.status(500).json({ success: false, error: 'Metrics are unavailable' });
  }
}

function handleUnsupported(req, res) {
  res.set('Allow', 'GET').status(405).json({ success: false, error: 'Method not allowed' });
}

module.exports = { requireMetricsClass, handleScrape, handleUnsupported };
