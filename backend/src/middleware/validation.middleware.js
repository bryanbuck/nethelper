const { body, param, query, validationResult } = require('express-validator');
const { VENDORS, PLATFORMS } = require('../constants/vendors');
const { LIST_FILTER_KEYS } = require('../constants/device-view');
const { filterValues, invalidValues } = require('../utils/device-filters');
const { ALERT_RULES, SEVERITIES, MAX_SETTLE_SECONDS } = require('../constants/alert-rules');
const { ACTIVITY_CATEGORIES, parseActivityId } = require('../constants/activity');
const { CHECK_STATUSES, CHECK_TYPE_IDS } = require('../constants/checks');
const { CLOUD_KINDS } = require('../services/topology/beyond');

const { WATCHED_TYPE, WATCHED_CATEGORIES, DEVICE_CLASSES, ALERT_DELAYS } = require('../constants/watched-devices');

/** True when a value has no control characters (line breaks, NUL, DEL). */
const noControlChars = (value) => ![...String(value ?? '')].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

const DEVICE_TYPES = ['access_point', 'switch', 'gateway', 'controller', 'other', WATCHED_TYPE];
// A watched device's alert delay: one of ALERT_DELAYS, or null for the rule's settle time.
function alertDelayField() {
  return body('alertDelaySeconds').optional({ values: 'undefined' })
    .custom((v) => v === null || ALERT_DELAYS.includes(v))
    .withMessage(`alertDelaySeconds must be null or one of ${ALERT_DELAYS.join(', ')}`);
}
// A watched device (type endpoint) names what kind of thing it is.
const watchedFields = [
  body('category').optional({ values: 'falsy' }).isIn(WATCHED_CATEGORIES).withMessage('Invalid category'),
  body('alertWhenOffline').optional().isBoolean().withMessage('alertWhenOffline must be true or false').toBoolean(),
  alertDelayField(),
];
const VENDOR_IDS = Object.keys(VENDORS);
const PLATFORM_IDS = Object.keys(PLATFORMS);

// Separated (aa:bb:.., aa-bb-.., aabb.ccdd.eeff) or bare hex: Mist reports
// MACs as bare hex, and the edit form sends them back unchanged.
const MAC_PATTERN = /^(?:[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{12})$/i;
const isMac = (value) => typeof value === 'string' && MAC_PATTERN.test(value);

// Handle validation errors
const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      error: errors.array().map((e) => e.msg).join('; '),
      errors: errors.array(),
    });
  }
  next();
};

// Device validation rules
const validateDevice = {
  merge: [
    body('targetId').isUUID().withMessage('Invalid device ID to keep'),
    body('sourceIds').isArray({ min: 1, max: 20 }).withMessage('sourceIds must list the devices to merge'),
    body('sourceIds.*').isUUID().withMessage('Invalid device ID to merge'),
    body('identityFrom').optional({ values: 'null' }).isUUID().withMessage('Invalid identityFrom device ID'),
    handleValidationErrors,
  ],

  assignCredential: [
    body('deviceIds').isArray({ min: 1, max: 500 }).withMessage('deviceIds must list 1 to 500 devices'),
    body('deviceIds.*').isUUID().withMessage('Invalid device ID'),
    body('apiCredentialId').optional({ values: 'null' }).isUUID().withMessage('Invalid credential ID'),
    handleValidationErrors,
  ],

  create: [
    body('name').trim().isLength({ min: 1 }).withMessage('Device name is required'),
    body('type').isIn(DEVICE_TYPES).withMessage('Invalid device type'),
    body('vendor').optional().isIn(VENDOR_IDS).withMessage('Invalid vendor'),
    body('platform').optional({ nullable: true }).isIn(PLATFORM_IDS).withMessage('Invalid platform'),
    body('ipAddress').trim().isIP().withMessage('IP address is required and must be valid'),
    body('serial').optional({ values: 'null' }).trim(),
    body('model').optional().trim(),
    body('macAddress').optional({ values: 'falsy' }).custom(isMac).withMessage('Invalid MAC address'),
    body('location').optional().trim().isLength({ max: 255 }).withMessage('Location is at most 255 characters'),
    body('managementMode').optional().isIn(['cloud', 'direct']).withMessage('Invalid management mode'),
    body('cloudIntegrationId').optional({ nullable: true }).isUUID().withMessage('Invalid cloud integration ID'),
    body('apiCredentialId').optional({ nullable: true }).isUUID().withMessage('Invalid credential ID'),
    body('sshClientReads').optional().isBoolean().withMessage('sshClientReads must be true or false').toBoolean(),
    body('sshConfigBackup').optional().isBoolean().withMessage('sshConfigBackup must be true or false').toBoolean(),
    body('pingEnabled').optional().isBoolean().withMessage('pingEnabled must be true or false').toBoolean(),
    ...watchedFields,
    handleValidationErrors,
  ],

  update: [
    param('deviceId').isUUID().withMessage('Invalid device ID'),
    body('name').optional().trim().isLength({ min: 1 }),
    body('type').optional().isIn(DEVICE_TYPES),
    body('vendor').optional().isIn(VENDOR_IDS).withMessage('Invalid vendor'),
    body('platform').optional({ nullable: true }).isIn(PLATFORM_IDS).withMessage('Invalid platform'),
    body('model').optional().trim(),
    // Blank clears it: cloud sync leaves some devices without an IP or location
    body('ipAddress').optional({ values: 'falsy' }).trim().isIP().withMessage('Invalid IP address'),
    body('serial').optional({ values: 'null' }).trim(),
    body('macAddress').optional({ values: 'falsy' }).custom(isMac).withMessage('Invalid MAC address'),
    body('location').optional({ values: 'null' }).trim().isLength({ max: 255 }).withMessage('Location is at most 255 characters'),
    body('managementMode').optional().isIn(['cloud', 'direct']).withMessage('Invalid management mode'),
    body('cloudIntegrationId').optional({ nullable: true }).isUUID().withMessage('Invalid cloud integration ID'),
    body('apiCredentialId').optional({ nullable: true }).isUUID().withMessage('Invalid credential ID'),
    body('sshClientReads').optional().isBoolean().withMessage('sshClientReads must be true or false').toBoolean(),
    body('sshConfigBackup').optional().isBoolean().withMessage('sshConfigBackup must be true or false').toBoolean(),
    body('pingEnabled').optional().isBoolean().withMessage('pingEnabled must be true or false').toBoolean(),
    ...watchedFields,
    handleValidationErrors,
  ],

  pingEnabled: [
    body('ids').isArray({ min: 1, max: 500 }).withMessage('ids must list 1 to 500 devices'),
    body('ids.*').isUUID().withMessage('Invalid device ID'),
    body('enabled').isBoolean().withMessage('enabled must be true or false').toBoolean(),
    handleValidationErrors,
  ],

  acknowledge: [
    body('ids').isArray({ min: 1, max: 500 }).withMessage('ids must list 1 to 500 devices'),
    body('ids.*').isUUID().withMessage('Invalid device ID'),
    body('acknowledged').isBoolean().withMessage('acknowledged must be true or false').toBoolean(),
    handleValidationErrors,
  ],
  offlineAlerts: [
    body('ids').isArray({ min: 1, max: 500 }).withMessage('ids must list 1 to 500 devices'),
    body('ids.*').isUUID().withMessage('Invalid device ID'),
    body('enabled').optional().isBoolean().withMessage('enabled must be true or false').toBoolean(),
    alertDelayField(),
    body().custom((b) => b.enabled !== undefined || b.alertDelaySeconds !== undefined)
      .withMessage('Send enabled, alertDelaySeconds, or both'),
    handleValidationErrors,
  ],
  watchedCategory: [
    body('ids').isArray({ min: 1, max: 500 }).withMessage('ids must list 1 to 500 devices'),
    body('ids.*').isUUID().withMessage('Invalid device ID'),
    body('category').isIn(WATCHED_CATEGORIES).withMessage(`category must be one of: ${WATCHED_CATEGORIES.join(', ')}`),
    handleValidationErrors,
  ],
};

// Automation validation rules
const validateAutomation = {
  create: [
    body('name').trim().isLength({ min: 1 }).withMessage('Automation name is required'),
    body('type').isIn(['configuration_backup', 'firmware_update', 'compliance_check', 'custom_script', 'monitoring_alert']).withMessage('Invalid automation type'),
    body('workflow').isObject().withMessage('Workflow must be an object'),
    body('description').optional().trim(),
    body('deviceGroupIds').optional().isArray().withMessage('Device group IDs must be an array'),
    handleValidationErrors,
  ],

  update: [
    param('automationId').isUUID().withMessage('Invalid automation ID'),
    body('name').optional().trim().isLength({ min: 1 }),
    body('type').optional().isIn(['configuration_backup', 'firmware_update', 'compliance_check', 'custom_script', 'monitoring_alert']),
    body('workflow').optional().isObject(),
    body('description').optional().trim(),
    body('active').optional().isBoolean(),
    body('deviceGroupIds').optional().isArray(),
    handleValidationErrors,
  ],

  execute: [
    param('automationId').isUUID().withMessage('Invalid automation ID'),
    body('deviceIds').optional().isArray().withMessage('Device IDs must be an array'),
    handleValidationErrors,
  ],
};

// Schedule validation rules
const validateSchedule = {
  create: [
    body('automationId').isUUID().withMessage('Valid automation ID is required'),
    body('cronExpression').trim().isLength({ min: 1 }).withMessage('Cron expression is required'),
    body('timezone').optional().trim().isLength({ min: 1 }),
    handleValidationErrors,
  ],

  update: [
    param('scheduleId').isUUID().withMessage('Invalid schedule ID'),
    body('cronExpression').optional().trim().isLength({ min: 1 }),
    body('timezone').optional().trim().isLength({ min: 1 }),
    body('active').optional().isBoolean(),
    handleValidationErrors,
  ],
};

// Device Group validation rules
const validateDeviceGroup = {
  create: [
    body('name').trim().isLength({ min: 1 }).withMessage('Group name is required'),
    body('description').optional().trim(),
    body('deviceIds').optional().isArray().withMessage('Device IDs must be an array'),
    handleValidationErrors,
  ],

  update: [
    param('groupId').isUUID().withMessage('Invalid group ID'),
    body('name').optional().trim().isLength({ min: 1 }),
    body('description').optional().trim(),
    body('deviceIds').optional().isArray(),
    handleValidationErrors,
  ],

  members: [
    param('groupId').isUUID().withMessage('Invalid group ID'),
    body('add').optional().isArray({ max: 5000 }).withMessage('add must be a list of device IDs'),
    body('add.*').isUUID().withMessage('Invalid device ID'),
    body('remove').optional().isArray({ max: 5000 }).withMessage('remove must be a list of device IDs'),
    body('remove.*').isUUID().withMessage('Invalid device ID'),
    body().custom((value) => (value?.add?.length || value?.remove?.length) > 0)
      .withMessage('Name devices to add or remove'),
    handleValidationErrors,
  ],

  remove: [
    param('groupId').isUUID().withMessage('Invalid group ID'),
    handleValidationErrors,
  ],
};

// Query validation rules
const validateQuery = {
  pagination: [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    handleValidationErrors,
  ],

  // GET /devices: page/limit opt into one page; sortBy is whitelisted by the service
  deviceList: [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('sortBy').optional().isString().isLength({ max: 50 }),
    query('sortOrder').optional().isIn(['asc', 'desc']),
    query('class').optional().isIn(DEVICE_CLASSES).withMessage('class must be network or watched'),
    query('category').optional().isIn(WATCHED_CATEGORIES).withMessage('Invalid category'),
    // The view's list filters: comma-separated values, each from the filter's set
    ...LIST_FILTER_KEYS.map((key) => query(key).optional().custom((raw) => {
      const bad = invalidValues(key, filterValues(raw));
      if (bad.length) throw new Error(`Invalid ${key}: ${bad.join(', ')}`);
      return true;
    })),
    query('location').optional().isString().isLength({ max: 200 }),
    handleValidationErrors,
  ],

  deviceLocations: [
    query('class').optional().isIn(DEVICE_CLASSES).withMessage('class must be network or watched'),
    handleValidationErrors,
  ],

  deviceFilters: [
    query('type').optional().isIn(DEVICE_TYPES),
    query('status').optional().isIn(['online', 'offline', 'warning', 'maintenance', 'unknown']),
    query('location').optional().trim(),
    query('search').optional().trim(),
    handleValidationErrors,
  ],

  executionFilters: [
    query('status').optional().isIn(['pending', 'running', 'success', 'failed', 'cancelled']),
    query('automationId').optional().isUUID(),
    query('deviceId').optional().isUUID(),
    handleValidationErrors,
  ],
};

// Saved Devices-page filters (services/saved-filter.service.js normalizes the view)
const validateSavedFilter = {
  create: [
    body('name').isString().trim().isLength({ min: 1, max: 60 }).withMessage('A name of 1 to 60 characters is required'),
    body('view').isObject().withMessage('view must be an object'),
    handleValidationErrors,
  ],
  update: [
    param('filterId').isUUID().withMessage('Invalid saved filter ID'),
    body('name').optional().isString().trim().isLength({ min: 1, max: 60 }).withMessage('Names are 1 to 60 characters'),
    body('view').optional().isObject().withMessage('view must be an object'),
    handleValidationErrors,
  ],
  remove: [
    param('filterId').isUUID().withMessage('Invalid saved filter ID'),
    handleValidationErrors,
  ],
};

// Personal API tokens (routes/api-token.routes.js). The service checks the
// values against the caller's role; these only check the shapes.
const apiTokenId = param('id').isUUID().withMessage('Invalid API token ID');
const validateApiToken = {
  create: [
    body('name').isString().trim().isLength({ min: 1, max: 60 }).withMessage('A name of 1 to 60 characters is required'),
    body('role').optional().isIn(['admin', 'operator', 'viewer']).withMessage('Invalid role'),
    body('dataClasses').optional().isArray({ min: 1 }).withMessage('dataClasses must be a non-empty list'),
    body('deviceScope').optional({ values: 'null' }).isObject().withMessage('deviceScope must be null or { groupIds }'),
    body('expiresInDays').optional().isInt({ min: 1, max: 365 }).withMessage('Tokens expire after 1 to 365 days'),
    handleValidationErrors,
  ],
  setDataClasses: [
    apiTokenId,
    body('dataClasses').isArray({ min: 1 }).withMessage('dataClasses must be a non-empty list'),
    handleValidationErrors,
  ],
  revoke: [apiTokenId, handleValidationErrors],
};

// Port Identity (routes under /devices/:deviceId/ports, /devices/ports/search).
// A port name arrives URL-encoded (1%2F1%2F4) and is decoded by Express.
const portParam = param('port').isString().trim().isLength({ min: 1, max: 64 }).withMessage('Invalid port')
  // eslint-disable-next-line no-control-regex
  .custom((value) => !/[\u0000-\u001f]/.test(value)).withMessage('Invalid port');
const optionalText = (field, max) => body(field).optional({ values: 'null' }).isString().withMessage(`${field} must be text`)
  .isLength({ max }).withMessage(`${field} is limited to ${max} characters`);
const validatePorts = {
  device: [param('deviceId').isUUID().withMessage('Invalid device ID'), handleValidationErrors],
  port: [param('deviceId').isUUID().withMessage('Invalid device ID'), portParam, handleValidationErrors],
  note: [
    param('deviceId').isUUID().withMessage('Invalid device ID'),
    portParam,
    optionalText('label', 64),
    optionalText('location', 255),
    optionalText('owner', 255),
    optionalText('notes', 4000),
    optionalText('portLabel', 64),
    body('kind').optional({ values: 'null' }).isIn(['auto', 'static', 'dynamic', 'uplink', 'unused']).withMessage('Invalid port kind'),
    body('expectedMac').optional({ values: 'falsy' }).custom(isMac).withMessage('expectedMac is not a MAC address'),
    handleValidationErrors,
  ],
  search: [query('q').isString().trim().isLength({ min: 2, max: 100 }).withMessage('Search needs 2 to 100 characters'), handleValidationErrors],
};

// API Credential validation rules
const validateApiCredential = {
  create: [
    body('name').trim().isLength({ min: 1, max: 255 }).withMessage('Credential name is required (max 255 characters)'),
    body('type').isIn(['switch', 'ap', 'gateway', 'controller', 'other']).withMessage('Invalid credential type'),
    body('deviceId').optional().isUUID().withMessage('Invalid device ID'),
    body('username').optional().trim(),
    body('password').optional().trim(),
    body('apiKey').optional().trim(),
    body('apiSecret').optional().trim(),
    body('enableSecret').optional().trim()
      // Typed into the device's CLI after "enable": a line break would type another command.
      .custom(noControlChars).withMessage('The enable secret cannot contain line breaks or control characters'),
    body('notes').optional().trim(),
    body('metadata').optional().isObject().withMessage('Metadata must be an object'),
    handleValidationErrors,
  ],

  update: [
    param('id').isUUID().withMessage('Invalid credential ID'),
    body('name').optional().trim().isLength({ min: 1, max: 255 }),
    body('type').optional().isIn(['switch', 'ap', 'gateway', 'controller', 'other']),
    body('deviceId').optional().isUUID(),
    body('username').optional().trim(),
    body('password').optional().trim(),
    body('apiKey').optional().trim(),
    body('apiSecret').optional().trim(),
    body('enableSecret').optional().trim()
      // Typed into the device's CLI after "enable": a line break would type another command.
      .custom(noControlChars).withMessage('The enable secret cannot contain line breaks or control characters'),
    body('notes').optional().trim(),
    body('metadata').optional().isObject(),
    handleValidationErrors,
  ],
};

// Discovery validation rules
const validateDiscovery = {
  scan: [
    body('subnets').optional().isArray().withMessage('Subnets must be an array'),
    body('subnets.*').optional().trim().matches(/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/).withMessage('Subnets must be CIDR strings'),
    handleValidationErrors,
  ],

  scanId: [
    param('scanId').isUUID().withMessage('Invalid scan ID'),
    handleValidationErrors,
  ],

  discoveredId: [
    param('discoveredId').isUUID().withMessage('Invalid discovered device ID'),
    handleValidationErrors,
  ],

  importDevice: [
    param('discoveredId').isUUID().withMessage('Invalid discovered device ID'),
    body('name').optional().trim().isLength({ min: 1 }),
    body('type').optional().isIn(['access_point', 'switch', 'gateway', WATCHED_TYPE]),
    ...watchedFields,
    body('serial').optional().trim().isLength({ min: 1 }),
    body('model').optional().trim(),
    body('location').optional().trim().isLength({ max: 255 }).withMessage('Location is at most 255 characters'),
    body('apiCredentialId').optional({ nullable: true }).isUUID().withMessage('Invalid credential ID'),
    body('updateExisting').optional().isBoolean(),
    handleValidationErrors,
  ],

  watch: [
    body('ids').isArray({ min: 1, max: 500 }).withMessage('ids must list 1 to 500 discovered devices'),
    body('ids.*').isUUID().withMessage('Invalid discovered device ID'),
    body('category').isIn(WATCHED_CATEGORIES).withMessage('Invalid category'),
    body('alertWhenOffline').optional().isBoolean().withMessage('alertWhenOffline must be true or false').toBoolean(),
    alertDelayField(),
    body('location').optional().trim().isLength({ max: 255 }).withMessage('Location is at most 255 characters'),
    handleValidationErrors,
  ],
};

// Config backup validation rules
const MAX_BULK_BASELINES = 1000;
const baselineNote = body('note').optional({ values: 'null' }).isString().trim()
  .isLength({ max: 500 }).withMessage('The note can be up to 500 characters');

// Config drift and baselines (routes/backup.routes.js).
const validateDrift = {
  deviceId: [
    param('deviceId').isUUID().withMessage('Invalid device ID'),
    handleValidationErrors,
  ],
  accept: [
    body('backupId').isUUID().withMessage('Invalid backup ID'),
    baselineNote,
    handleValidationErrors,
  ],
  acceptMany: [
    body('backupIds').isArray({ min: 1, max: MAX_BULK_BASELINES }).withMessage(`Choose 1 to ${MAX_BULK_BASELINES} backups`),
    body('backupIds.*').isUUID().withMessage('Backup IDs must be UUIDs'),
    baselineNote,
    handleValidationErrors,
  ],
};

const validateBackup = {
  list: [
    query('deviceId').optional().isUUID(),
    query('scheduleId').optional().isUUID(),
    query('status').optional().isIn(['pending', 'running', 'success', 'failed']),
    query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
    query('offset').optional().isInt({ min: 0 }).toInt(),
    handleValidationErrors,
  ],

  run: [
    body('deviceIds').isArray({ min: 1 }).withMessage('At least one device ID is required'),
    body('deviceIds.*').isUUID().withMessage('Device IDs must be UUIDs'),
    handleValidationErrors,
  ],

  backupId: [
    param('backupId').isUUID().withMessage('Invalid backup ID'),
    handleValidationErrors,
  ],

  // content / download: optional artifact kind (default: the primary)
  content: [
    param('backupId').isUUID().withMessage('Invalid backup ID'),
    query('kind').optional().isIn(['cli', 'structured']).withMessage('kind must be cli or structured'),
    handleValidationErrors,
  ],

  diff: [
    param('backupId').isUUID().withMessage('Invalid backup ID'),
    param('otherId').isUUID().withMessage('Invalid backup ID'),
    query('kind').optional().isIn(['cli', 'structured']).withMessage('kind must be cli or structured'),
    handleValidationErrors,
  ],

  scheduleId: [
    param('scheduleId').isUUID().withMessage('Invalid schedule ID'),
    handleValidationErrors,
  ],

  // Cloud-scope backups. integrationId is not always a UUID (the env-backed
  // Central integration is "env:aruba_central").
  scopeList: [
    query('integrationId').optional().isString().isLength({ min: 1, max: 100 }),
    query('scopeType').optional().isIn(['org', 'site', 'group']),
    query('scopeId').optional().isString().isLength({ min: 1, max: 200 }),
    query('status').optional().isIn(['pending', 'running', 'success', 'failed']),
    query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
    query('offset').optional().isInt({ min: 0 }).toInt(),
    handleValidationErrors,
  ],

  scopeRun: [
    body('integrationId').optional({ values: 'null' }).isString().isLength({ min: 1, max: 100 }),
    handleValidationErrors,
  ],

  scopeBackupId: [
    param('scopeBackupId').isUUID().withMessage('Invalid scope backup ID'),
    handleValidationErrors,
  ],

  scopeDiff: [
    param('scopeBackupId').isUUID().withMessage('Invalid scope backup ID'),
    param('otherId').isUUID().withMessage('Invalid scope backup ID'),
    handleValidationErrors,
  ],

  scheduleCreate: [
    body('name').trim().isLength({ min: 1 }).withMessage('Schedule name is required'),
    body('cronExpression').trim().isLength({ min: 1 }).withMessage('Cron expression is required'),
    body('timezone').optional().trim().isLength({ min: 1 }),
    body('active').optional().isBoolean(),
    body('deviceSelection').optional().isObject().withMessage('Device selection must be an object'),
    body('deviceSelection.mode').optional().isIn(['all', 'types', 'devices']),
    body('retentionDays').optional().isInt({ min: 0, max: 3650 }).toInt(),
    body('retentionMaxCount').optional().isInt({ min: 0, max: 1000 }).toInt(),
    body('includeScopes').optional().isBoolean().toBoolean(),
    handleValidationErrors,
  ],

  scheduleUpdate: [
    param('scheduleId').isUUID().withMessage('Invalid schedule ID'),
    body('name').optional().trim().isLength({ min: 1 }),
    body('cronExpression').optional().trim().isLength({ min: 1 }),
    body('timezone').optional().trim().isLength({ min: 1 }),
    body('active').optional().isBoolean(),
    body('deviceSelection').optional().isObject(),
    body('deviceSelection.mode').optional().isIn(['all', 'types', 'devices']),
    body('retentionDays').optional().isInt({ min: 0, max: 3650 }).toInt(),
    body('retentionMaxCount').optional().isInt({ min: 0, max: 1000 }).toInt(),
    body('includeScopes').optional().isBoolean().toBoolean(),
    handleValidationErrors,
  ],
};

// General validation helpers
const validateUUID = (paramName) => [
  param(paramName).isUUID().withMessage(`Invalid ${paramName}`),
  handleValidationErrors,
];

// Network Map (services/topology/)
const cloudBody = [
    body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('name must be 1 to 80 characters'),
    body('kind').isIn(CLOUD_KINDS).withMessage(`kind must be one of ${CLOUD_KINDS.join(', ')}`),
    body('links').isArray({ min: 1, max: 100 }).withMessage('links must name at least one device'),
    body('links.*.node').matches(/^(device|ghost):.{1,250}$/).withMessage('links must point at a device or neighbor on the map'),
    body('links.*.label').optional({ values: 'null' }).isString().isLength({ max: 60 }).withMessage('a line label is at most 60 characters'),
];

const validateTopology = {
  graph: [
    query('site').optional().isString().isLength({ min: 1, max: 200 }),
    query('includeDiscovered').optional().isBoolean().toBoolean(),
    handleValidationErrors,
  ],

  changes: [
    query('since').optional().isISO8601().withMessage('since must be an ISO timestamp'),
    query('deviceId').optional().isUUID(),
    query('limit').optional().isInt({ min: 1, max: 500 }).toInt(),
    handleValidationErrors,
  ],

  collect: [
    body('deviceIds').optional().isArray({ max: 1000 }).withMessage('deviceIds must be an array'),
    body('deviceIds.*').optional().isUUID().withMessage('deviceIds must be device IDs'),
    handleValidationErrors,
  ],

  layoutScope: [
    param('scope').matches(/^(all|site:.{1,200})$/).withMessage('scope must be "all" or "site:<location>"'),
    handleValidationErrors,
  ],

  saveLayout: [
    param('scope').matches(/^(all|site:.{1,200})$/).withMessage('scope must be "all" or "site:<location>"'),
    body('positions').isObject().withMessage('positions must be an object of { x, y } by node id'),
    handleValidationErrors,
  ],

  createCloud: [...cloudBody, handleValidationErrors],
  updateCloud: [param('cloudId').isUUID().withMessage('Invalid cloudId'), ...cloudBody, handleValidationErrors],
  cloudId: [param('cloudId').isUUID().withMessage('Invalid cloudId'), handleValidationErrors],
};

const validateAlerts = {
  list: [
    query('status').optional().isIn(['active', 'open', 'acknowledged', 'resolved', 'all']),
    query('severity').optional().custom((value) => String(value).split(',').every((s) => SEVERITIES.includes(s.trim())))
      .withMessage(`severity must be one or more of ${SEVERITIES.join(', ')}`),
    query('rule').optional().isIn(Object.keys(ALERT_RULES)),
    query('deviceId').optional().isUUID(),
    query('q').optional().isString().isLength({ max: 200 }),
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
    handleValidationErrors,
  ],

  ids: [
    body('ids').isArray({ min: 1, max: 1000 }).withMessage('ids must be a non-empty array'),
    body('ids.*').isUUID().withMessage('ids must be alert IDs'),
    handleValidationErrors,
  ],

  updateRule: [
    param('key').isIn(Object.keys(ALERT_RULES)).withMessage('Unknown alert rule'),
    body('enabled').optional().isBoolean().toBoolean(),
    body('severity').optional().isIn(SEVERITIES),
    body('settleSeconds').optional().isInt({ min: 0, max: MAX_SETTLE_SECONDS }).toInt(),
    handleValidationErrors,
  ],
};

const validateActivity = {
  id: [
    param('id').custom((value) => Boolean(parseActivityId(value))).withMessage('Invalid activity id'),
    handleValidationErrors,
  ],
  list: [
    query('categories').optional().custom((value) => String(value).split(',').every((c) => ACTIVITY_CATEGORIES.includes(c.trim())))
      .withMessage(`categories must be one or more of ${ACTIVITY_CATEGORIES.join(', ')}`),
    query('deviceId').optional().isUUID(),
    query('vendor').optional().isIn(VENDOR_IDS),
    query('watchedCategory').optional().isIn(WATCHED_CATEGORIES).withMessage('Invalid watched category'),
    query('groupId').optional().isUUID(),
    query('q').optional().isString().isLength({ max: 100 }),
    query('before').optional().isISO8601().withMessage('before must be an ISO timestamp'),
    query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
    handleValidationErrors,
  ],
};

// Service checks: the service checks every body field (services/checks/check.service.js).
const listOf = (allowed) => (value) => String(value).split(',').every((v) => allowed.includes(v.trim()));
const validateChecks = {
  list: [
    query('deviceId').optional().custom((v) => v === 'none' || /^[0-9a-f-]{36}$/i.test(v)).withMessage('deviceId must be a device id or none'),
    query('status').optional().custom(listOf(CHECK_STATUSES)).withMessage(`status must be one or more of ${CHECK_STATUSES.join(', ')}`),
    query('type').optional().custom(listOf(CHECK_TYPE_IDS)).withMessage(`type must be one or more of ${CHECK_TYPE_IDS.join(', ')}`),
    query('q').optional().isString().isLength({ max: 100 }),
    handleValidationErrors,
  ],
  id: [
    param('checkId').isUUID().withMessage('Invalid check id'),
    handleValidationErrors,
  ],
  body: [
    body().custom((v) => v && typeof v === 'object' && !Array.isArray(v)).withMessage('Send the check as a JSON object'),
    body('type').isIn(CHECK_TYPE_IDS).withMessage(`type must be one of ${CHECK_TYPE_IDS.join(', ')}`).optional({ values: 'undefined' }),
    handleValidationErrors,
  ],
};

const validateOptionalUUID = (paramName) => [
  param(paramName).optional().isUUID().withMessage(`Invalid ${paramName}`),
  handleValidationErrors,
];

module.exports = {
  handleValidationErrors,
  validateChecks,
  validateDevice,
  validateAutomation,
  validateSchedule,
  validateDeviceGroup,
  validateSavedFilter,
  validateApiToken,
  validatePorts,
  validateApiCredential,
  validateDiscovery,
  validateBackup,
  validateDrift,
  validateTopology,
  validateAlerts,
  validateActivity,
  validateQuery,
  validateUUID,
  validateOptionalUUID,
};