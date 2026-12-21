/**
 * Monitoring tools (ROADMAP item 27): Settings -> Monitoring and the feeds
 * under /metrics. Mirrored by frontend/src/models/monitoring.js (parity-tested).
 */

// Device links: URL templates an admin sets (Settings -> Monitoring), shown on
// the device page as "Open in <label>". Each {{placeholder}} is replaced by the
// device's value, URL-encoded; a device without that value gets no link.
const DEVICE_LINK_PLACEHOLDERS = ['id', 'name', 'ip', 'serial', 'mac', 'model', 'location'];

const DEVICE_LINKS = {
  MAX_LINKS: 5,
  MAX_LABEL_LENGTH: 40,
  MAX_URL_LENGTH: 500,
};

// GET /metrics/check: Nagios plugin states and their exit codes.
const CHECK_STATES = { OK: 0, WARNING: 1, CRITICAL: 2, UNKNOWN: 3 };

module.exports = { DEVICE_LINK_PLACEHOLDERS, DEVICE_LINKS, CHECK_STATES };
