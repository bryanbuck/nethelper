/**
 * The endpoints for monitoring tools, mounted in app.js behind
 * authenticateApiToken (ROADMAP item 27):
 *   GET /metrics            Prometheus text (metrics.service.js)
 *   GET /metrics/inventory  the device list as JSON, for Zabbix discovery (inventory.service.js)
 *   GET /metrics/check      a Nagios plugin result (check.service.js)
 * All need the site's opt-in (Settings -> Monitoring) and a token with the
 * metrics data class.
 */
const logger = require('../../utils/logger');
const metricsService = require('./metrics.service');
const inventoryService = require('./inventory.service');
const checkService = require('./check.service');
const monitoringConfig = require('./monitoring-config.service');
const { CONTENT_TYPE } = require('../../utils/prom-format');

const OFF_MESSAGE = 'Metrics export is turned off. An admin can turn it on in Settings → Monitoring.';

/** 404 until an admin turns metrics export on (before the token is checked). */
async function requireMetricsEnabled(req, res, next) {
  try {
    if (await monitoringConfig.metricsActive()) return next();
    return res.status(404).json({ success: false, error: OFF_MESSAGE });
  } catch (error) {
    logger.error('Could not read the metrics export setting', { message: error.message });
    return res.status(503).json({ success: false, error: 'Metrics are unavailable' });
  }
}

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

async function handleInventory(req, res) {
  try {
    const cls = typeof req.query.class === 'string' ? req.query.class : undefined;
    if (cls !== undefined && !inventoryService.CLASSES.includes(cls)) {
      return res.status(400).json({ success: false, error: `class is ${inventoryService.CLASSES.join(' or ')}` });
    }
    const devices = await inventoryService.inventory(req.metricsAccess, { class: cls });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(devices);
  } catch (error) {
    logger.error('Metrics inventory failed', { message: error.message });
    return res.status(500).json({ success: false, error: 'The inventory is unavailable' });
  }
}

/**
 * A result is always 200, UNKNOWN included (no such device): the plugin reads
 * the state from the text. Errors before a result (auth, limits) keep their
 * HTTP status, which the plugin reports as UNKNOWN.
 */
async function handleCheck(req, res) {
  const json = req.query.format === 'json';
  let outcome;
  try {
    const device = typeof req.query.device === 'string' ? req.query.device : undefined;
    outcome = await checkService.check(req.metricsAccess, { device });
  } catch (error) {
    logger.error('Metrics check failed', { message: error.message });
    outcome = checkService.result('UNKNOWN', 'NetHelper could not read its data');
  }
  res.setHeader('Cache-Control', 'no-store');
  if (json) return res.status(200).json(outcome);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.status(200).end(`${outcome.output}\n`);
}

function handleUnsupported(req, res) {
  res.set('Allow', 'GET').status(405).json({ success: false, error: 'Method not allowed' });
}

module.exports = {
  requireMetricsEnabled, requireMetricsClass, handleScrape, handleInventory, handleCheck, handleUnsupported, OFF_MESSAGE,
};
