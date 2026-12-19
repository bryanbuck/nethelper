/**
 * The Devices list's filters (GET /devices, the Devices page) as a Prisma
 * `where`. Every filter but location takes several values, any of which
 * matches; filters are ANDed. Value sets live in constants/device-view.js.
 */
const {
  LIST_FILTER_KEYS, STATUS_VALUES, CONNECTION_VALUES, MONITORING_VALUES, NO_VALUE, ANY_VALUE,
  MAX_VALUE_LENGTH, MAX_FILTER_VALUES,
} = require('../constants/device-view');
const { VENDORS, PLATFORMS } = require('../constants/vendors');
const { WATCHED_TYPE } = require('../constants/watched-devices');
const { statusWhere } = require('./device-status');

const DEVICE_TYPES = ['access_point', 'switch', 'gateway', 'controller', 'other', WATCHED_TYPE];

/**
 * The values a filter may take where the set is fixed; the others hold ids
 * (cloud, credential, group), each beside its 'none'/'any' sentinels.
 */
const ALLOWED_VALUES = {
  status: STATUS_VALUES,
  type: DEVICE_TYPES,
  vendor: Object.keys(VENDORS),
  platform: [...Object.keys(PLATFORMS), NO_VALUE],
  connection: CONNECTION_VALUES,
  monitoring: MONITORING_VALUES,
};

/**
 * A list filter's values from a query or a saved filter: a comma-separated
 * string, an array of them (repeated query params), or nothing. Trimmed,
 * de-duplicated, at most MAX_FILTER_VALUES.
 */
function filterValues(raw) {
  const parts = (Array.isArray(raw) ? raw : [raw])
    .filter((v) => typeof v === 'string')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim().slice(0, MAX_VALUE_LENGTH))
    .filter(Boolean);
  return [...new Set(parts)].slice(0, MAX_FILTER_VALUES);
}

/** The values of `key` that its fixed set doesn't allow (always [] for id filters). */
function invalidValues(key, values) {
  const allowed = ALLOWED_VALUES[key];
  return allowed ? values.filter((v) => !allowed.includes(v)) : [];
}

/** The Devices list `class` filter as a where clause: network gear, or watched devices. */
function classWhere(deviceClass) {
  if (deviceClass === 'watched') return { type: WATCHED_TYPE };
  if (deviceClass === 'network') return { type: { not: WATCHED_TYPE } };
  return {};
}

const anyOf = (clauses) => (clauses.length === 1 ? clauses[0] : { OR: clauses });

/** A column holding an id, with the 'none' (null) and 'any' (set) sentinels. */
function idClauses(values, column, { any } = {}) {
  const clauses = [];
  if (values.includes(NO_VALUE)) clauses.push({ [column]: null });
  if (values.includes(ANY_VALUE)) clauses.push(any || { [column]: { not: null } });
  const ids = values.filter((v) => v !== NO_VALUE && v !== ANY_VALUE);
  if (ids.length) clauses.push({ [column]: { in: ids } });
  return clauses;
}

const TESTED_NOT_OK = { OR: [{ apiTestStatus: { not: 'success' } }, { apiTestStatus: null }] };

// Matches the table's API status column (DeviceTable.vue getApiConnectionStatus)
const CONNECTION_WHERE = {
  connected: { apiCredentialId: { not: null }, apiLastTested: { not: null }, apiTestStatus: 'success' },
  failed: { AND: [{ apiCredentialId: { not: null } }, { apiLastTested: { not: null } }, TESTED_NOT_OK] },
  untested: { apiCredentialId: { not: null }, apiLastTested: null },
  'no-credential': { apiCredentialId: null },
};

const MONITORING_WHERE = {
  'ping-off': { pingEnabled: false },
  live: { liveMonitoring: true },
};

/** One list filter's values as the clauses any of which must match. */
const LIST_CLAUSES = {
  // The same status the list shows (ping first, then the cloud; utils/device-status.js)
  status: (values) => values.map((v) => statusWhere(v)),
  type: (values) => [{ type: { in: values } }],
  vendor: (values) => [{ vendor: { in: values } }],
  platform: (values) => idClauses(values, 'platform'),
  // cloud: 'none' = managed directly, 'any' = any cloud (incl. the env-var
  // Central fallback, whose devices have no integration id), or integration ids
  cloud: (values) => {
    const clauses = [];
    if (values.includes(NO_VALUE)) clauses.push({ managementMode: 'direct' });
    if (values.includes(ANY_VALUE)) clauses.push({ managementMode: 'cloud' });
    const ids = values.filter((v) => v !== NO_VALUE && v !== ANY_VALUE);
    if (ids.length) clauses.push({ cloudIntegrationId: { in: ids } });
    return clauses;
  },
  connection: (values) => values.map((v) => CONNECTION_WHERE[v]),
  monitoring: (values) => values.map((v) => MONITORING_WHERE[v]),
  credential: (values) => idClauses(values, 'apiCredentialId'),
  group: (values) => {
    const clauses = [];
    if (values.includes(NO_VALUE)) clauses.push({ deviceGroups: { none: {} } });
    const ids = values.filter((v) => v !== NO_VALUE);
    if (ids.length) clauses.push({ deviceGroups: { some: { id: { in: ids } } } });
    return clauses;
  },
};

const SEARCH_FIELDS = ['name', 'serial', 'ipAddress', 'model', 'location', 'macAddress'];

/**
 * The `where` for a set of list filters (raw query values or arrays),
 * `location`, `search`, `class` and `category`. Values outside a fixed set
 * are ignored (the route refuses them first).
 */
function deviceListWhere(filters = {}) {
  const and = [];
  const scope = classWhere(filters.class);
  if (Object.keys(scope).length) and.push(scope);
  if (filters.category) and.push({ category: filters.category });

  for (const key of LIST_FILTER_KEYS) {
    let values = filterValues(filters[key]);
    const bad = invalidValues(key, values);
    if (bad.length) values = values.filter((v) => !bad.includes(v));
    if (!values.length) continue;
    const clauses = LIST_CLAUSES[key](values).filter(Boolean);
    if (clauses.length) and.push(anyOf(clauses));
  }

  if (typeof filters.location === 'string' && filters.location.trim()) {
    and.push({ location: { contains: filters.location.trim(), mode: 'insensitive' } });
  }
  if (typeof filters.search === 'string' && filters.search.trim()) {
    const search = filters.search.trim();
    and.push({ OR: SEARCH_FIELDS.map((field) => ({ [field]: { contains: search, mode: 'insensitive' } })) });
  }
  return and.length ? { AND: and } : {};
}

module.exports = {
  DEVICE_TYPES, ALLOWED_VALUES, filterValues, invalidValues, classWhere, deviceListWhere,
};
