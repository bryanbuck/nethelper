/**
 * Settings -> Monitoring (ROADMAP item 27): the site's opt-in for metrics
 * export and the device page's "Open in" links. One MonitoringConfig row.
 *
 * Metrics export (/metrics, /metrics/inventory, /metrics/check and the
 * `metrics` token class) is off until an admin turns it on: with no row, or
 * metricsEnabled false, those endpoints answer 404 and no token can be given
 * the class. METRICS_ENABLED=false on the server is a hard off whatever the
 * row says (the routes aren't mounted at all).
 *
 * Nothing here is secret, so every signed-in role reads it (the device page
 * needs the links, the token dialog the switch); only admins change it.
 * The row is cached in memory and dropped on every save (single instance,
 * like email-server.service.js); the TTL only bounds a change made elsewhere.
 */
const { getPrisma } = require('../../config/database');
const audit = require('../audit.service');
const logger = require('../../utils/logger');
const { DEVICE_LINK_PLACEHOLDERS, DEVICE_LINKS } = require('../../constants/monitoring');

const CACHE_MS = 30 * 1000;
const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

class MonitoringConfigError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const serverDisabled = () => process.env.METRICS_ENABLED === 'false';

let cached = null; // { at, row }

async function getRow() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.row;
  const row = await getPrisma().monitoringConfig.findFirst({ orderBy: { createdAt: 'asc' } });
  cached = { at: Date.now(), row };
  return row;
}

function invalidate() {
  cached = null;
}

/**
 * Check one URL template: http(s) only (written out, not from a placeholder),
 * known placeholders only, and a valid URL once filled with sample values.
 */
function checkTemplate(url, index) {
  const where = `Link ${index + 1}`;
  if (typeof url !== 'string' || !url.trim()) throw new MonitoringConfigError(`${where}: a URL is required`);
  const text = url.trim();
  if (text.length > DEVICE_LINKS.MAX_URL_LENGTH) {
    throw new MonitoringConfigError(`${where}: URLs are at most ${DEVICE_LINKS.MAX_URL_LENGTH} characters`);
  }
  if (!/^https?:\/\//i.test(text)) throw new MonitoringConfigError(`${where}: the URL must start with http:// or https://`);
  const unknown = [...text.matchAll(PLACEHOLDER)].map((m) => m[1]).filter((p) => !DEVICE_LINK_PLACEHOLDERS.includes(p));
  if (unknown.length) {
    throw new MonitoringConfigError(`${where}: unknown placeholder {{${unknown[0]}}}; use ${DEVICE_LINK_PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}`);
  }
  let parsed;
  try {
    parsed = new URL(text.replace(PLACEHOLDER, 'x'));
  } catch {
    throw new MonitoringConfigError(`${where}: not a valid URL`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new MonitoringConfigError(`${where}: the URL must start with http:// or https://`);
  return text;
}

/** [{ label, url }] from a request body, or a MonitoringConfigError. */
function normalizeLinks(value) {
  if (!Array.isArray(value)) throw new MonitoringConfigError('deviceLinks must be a list');
  if (value.length > DEVICE_LINKS.MAX_LINKS) throw new MonitoringConfigError(`At most ${DEVICE_LINKS.MAX_LINKS} device links`);
  return value.map((link, index) => {
    const label = typeof link?.label === 'string' ? link.label.trim() : '';
    if (!label) throw new MonitoringConfigError(`Link ${index + 1}: a label is required`);
    if (label.length > DEVICE_LINKS.MAX_LABEL_LENGTH) {
      throw new MonitoringConfigError(`Link ${index + 1}: labels are at most ${DEVICE_LINKS.MAX_LABEL_LENGTH} characters`);
    }
    return { label, url: checkTemplate(link?.url, index) };
  });
}

const storedLinks = (row) => (Array.isArray(row?.deviceLinks) ? row.deviceLinks : []);

/** The Settings card, and what every page needs. */
function view(row) {
  const metricsEnabled = Boolean(row?.metricsEnabled);
  const metricsAvailable = !serverDisabled();
  return {
    metricsEnabled,
    metricsAvailable,
    // what applies now: both the server and the setting allow it
    metricsActive: metricsEnabled && metricsAvailable,
    deviceLinks: storedLinks(row),
    updatedAt: row?.updatedAt ?? null,
  };
}

async function get() {
  return view(await getRow());
}

/** Is metrics export on right now? (Read on every scrape: cached.) */
async function metricsActive() {
  if (serverDisabled()) return false;
  return Boolean((await getRow())?.metricsEnabled);
}

/**
 * Admin save. Either field may be left out to keep it.
 * @param {{ metricsEnabled?: boolean, deviceLinks?: Array }} body
 */
async function update(body = {}, user, req) {
  const data = {};
  if (body.metricsEnabled !== undefined) {
    if (typeof body.metricsEnabled !== 'boolean') throw new MonitoringConfigError('metricsEnabled must be true or false');
    data.metricsEnabled = body.metricsEnabled;
  }
  if (body.deviceLinks !== undefined) data.deviceLinks = normalizeLinks(body.deviceLinks);
  if (!Object.keys(data).length) throw new MonitoringConfigError('Nothing to change');

  const prisma = getPrisma();
  const before = await prisma.monitoringConfig.findFirst({ orderBy: { createdAt: 'asc' } });
  const row = before
    ? await prisma.monitoringConfig.update({ where: { id: before.id }, data: { ...data, updatedById: user.id } })
    : await prisma.monitoringConfig.create({ data: { ...data, updatedById: user.id } });
  invalidate();

  const changes = {};
  if (data.metricsEnabled !== undefined && data.metricsEnabled !== Boolean(before?.metricsEnabled)) {
    changes.metricsEnabled = data.metricsEnabled;
  }
  if (data.deviceLinks && JSON.stringify(data.deviceLinks) !== JSON.stringify(storedLinks(before))) {
    changes.deviceLinks = data.deviceLinks.map((l) => l.label);
  }
  if (Object.keys(changes).length) {
    await audit.record({ action: 'monitoring.updated', entity: 'MonitoringConfig', entityId: row.id, userId: user.id, changes, req });
    if (changes.metricsEnabled !== undefined) {
      logger.info(`Metrics export turned ${changes.metricsEnabled ? 'on' : 'off'}`, { userId: user.id });
    }
  }
  return view(row);
}

module.exports = {
  get,
  update,
  metricsActive,
  invalidate,
  normalizeLinks,
  MonitoringConfigError,
};
