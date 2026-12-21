/**
 * LLM integration (ROADMAP item 25): what an MCP client or a model may read.
 * Mirrored by frontend/src/models/api-tokens.js (parity-tested).
 *
 * Data classes, in rising order of sensitivity. Every tool in the registry
 * declares one; a token (later an LLM provider config) lists the classes it
 * may use, and tools outside them are not offered at all.
 *   inventory  device names, models, platforms, status, alerts, activity
 *   metrics    scrape GET /metrics (services/metrics/metrics.service.js):
 *              device status, ping, backup and alert figures, as Prometheus
 *              text for a monitoring tool; on its own it offers no MCP tool,
 *              and no other class opens /metrics, so a token kept in a
 *              scraper's config is good for nothing else
 *   network    topology, neighbors, VLANs/VXLAN, port state, PoE, STP
 *   identity   who is on the network: client MACs, IPs, hostnames, usernames
 *   config     configuration text and diffs, always scrubbed of secrets
 *              (utils/config-scrub.js); granted only by an admin, and only
 *              honored while the token's role may read backup contents
 * Credentials and secrets are in no class: no tool returns them.
 */

const DATA_CLASSES = ['inventory', 'metrics', 'network', 'identity', 'config'];

// What a user may pick for their own token; config is added by an admin.
const SELF_SERVICE_DATA_CLASSES = ['inventory', 'metrics', 'network', 'identity'];

// Roles that may read config contents (the same gate as backup content).
const CONFIG_ROLES = ['admin', 'operator'];

const ROLE_RANK = { viewer: 0, operator: 1, admin: 2 };

const API_TOKEN = {
  PREFIX: 'nh_',
  // Characters after the prefix shown to tell tokens apart.
  DISPLAY_CHARS: 6,
  MAX_PER_USER: 20,
  MAX_NAME_LENGTH: 60,
  DEFAULT_EXPIRY_DAYS: 90,
  MAX_EXPIRY_DAYS: 365,
  // lastUsedAt is written at most this often per token.
  TOUCH_INTERVAL_MS: 60 * 1000,
};

module.exports = { DATA_CLASSES, SELF_SERVICE_DATA_CLASSES, CONFIG_ROLES, ROLE_RANK, API_TOKEN };
