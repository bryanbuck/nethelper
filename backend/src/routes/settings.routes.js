const express = require('express');
const router = express.Router();
const settingsController = require('../controllers/settings.controller');
const notificationChannels = require('../controllers/notification-channel.controller');
const emailServer = require('../controllers/email-server.controller');
const aiSettings = require('../controllers/ai-settings.controller');
const portController = require('../controllers/port.controller');
const monitoring = require('../controllers/monitoring.controller');
const reports = require('../controllers/report.controller');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { validateApiCredential, validateUUID } = require('../middleware/validation.middleware');

// All routes require authentication
router.use(authenticate);

// API Credentials routes

// Get all API credentials for authenticated user
router.get('/api-credentials', settingsController.getApiCredentials);

// Get API credential by device ID
router.get('/api-credentials/device/:deviceId', validateUUID('deviceId'), settingsController.getApiCredentialByDevice);

// Get specific API credential
router.get('/api-credentials/:id', validateUUID('id'), settingsController.getApiCredential);

// Create new API credential
router.post(
  '/api-credentials',
  authorize('admin', 'operator'),
  validateApiCredential.create,
  settingsController.createApiCredential
);

// Update API credential
router.put(
  '/api-credentials/:id',
  authorize('admin', 'operator'),
  validateApiCredential.update,
  settingsController.updateApiCredential
);

// Delete API credential
router.delete(
  '/api-credentials/:id',
  authorize('admin', 'operator'),
  validateUUID('id'),
  settingsController.deleteApiCredential
);

// Test API credential
router.post(
  '/api-credentials/:id/test',
  authorize('admin', 'operator'),
  validateUUID('id'),
  settingsController.testApiCredential
);

// Cloud Integration routes (Aruba Central, Juniper Mist, Cisco Meraki).
// Several integrations can be active at once, including multiple tenants of
// the same provider — see docs/MULTI_VENDOR_ROADMAP.md.

// List configured cloud integrations (+ the catalog of supported providers)
router.get('/cloud-integrations', settingsController.getCloudIntegrations);

// Create a cloud integration
router.post(
  '/cloud-integrations',
  authorize('admin'),
  settingsController.createCloudIntegration
);

// Update a cloud integration
router.put(
  '/cloud-integrations/:id',
  authorize('admin'),
  validateUUID('id'),
  settingsController.updateCloudIntegration
);

// Test a cloud integration's credentials
router.post(
  '/cloud-integrations/:id/test',
  authorize('admin'),
  validateUUID('id'),
  settingsController.testCloudIntegration
);

// Delete a cloud integration
router.delete(
  '/cloud-integrations/:id',
  authorize('admin'),
  validateUUID('id'),
  settingsController.deleteCloudIntegration
);

// DEPRECATED Aruba Central Configuration routes — kept for one release while
// clients migrate to /cloud-integrations. They operate on the aruba_central
// rows of the CloudIntegration table.

// Get Aruba Central configuration
router.get('/aruba-central', settingsController.getArubaCentralConfig);

// Save Aruba Central configuration
router.post(
  '/aruba-central',
  authorize('admin'),  // Only admins can configure Aruba Central
  settingsController.saveArubaCentralConfig
);

// Test Aruba Central configuration
router.post(
  '/aruba-central/test',
  authorize('admin'),
  settingsController.testArubaCentralConfig
);

// Delete Aruba Central configuration
router.delete(
  '/aruba-central/:id',
  authorize('admin'),
  validateUUID('id'),
  settingsController.deleteArubaCentralConfig
);

// --- Git backup mirror (admin only) ---
// Storage configuration for the config-backup Git mirror. Secrets are masked
// on read; a blank secret on write keeps the stored value.
router.get('/git-backup', authorize('admin'), settingsController.getGitBackupConfig);
router.put('/git-backup', authorize('admin'), settingsController.saveGitBackupConfig);
router.post('/git-backup/test', authorize('admin'), settingsController.testGitBackupConfig);
router.delete('/git-backup', authorize('admin'), settingsController.deleteGitBackupConfig);

// Port Identity collection (Settings -> Data collection, admin only)
router.get('/port-clients', authorize('admin'), portController.getConfig);
router.put('/port-clients', authorize('admin'), portController.saveConfig);
router.delete('/port-clients/clients', authorize('admin'), portController.purgeClients);

// Monitoring tools (metrics export opt-in, device links): every role reads
// (the device page and token dialog need it; nothing secret), admins change.
router.get('/monitoring', monitoring.get);
router.put('/monitoring', authorize('admin'), monitoring.save);

// The time zone report days follow: every role reads, admins change.
router.get('/reports', reports.getConfig);
router.put('/reports', authorize('admin'), reports.saveConfig);

// LLM provider for automation AI steps (admin only)
router.get('/ai', authorize('admin'), aiSettings.get);
router.put('/ai', authorize('admin'), aiSettings.save);
router.delete('/ai', authorize('admin'), aiSettings.remove);
router.post('/ai/test', authorize('admin'), aiSettings.test);
router.get('/ai/usage', authorize('admin'), aiSettings.usage);

// The mail server email channels send through (admin only; SMTP_HOST in the
// environment takes precedence and makes these read-only).
router.get('/email-server', authorize('admin'), emailServer.get);
router.put('/email-server', authorize('admin'), emailServer.save);
router.delete('/email-server', authorize('admin'), emailServer.remove);
router.post('/email-server/verify', authorize('admin'), emailServer.verify);
router.post('/email-server/test', authorize('admin'), emailServer.test);

// Alert notification channels (email / webhook), admin only: webhook URLs
// and recipients are sensitive, and channels apply to everyone's alerts.
router.get('/notification-channels', authorize('admin'), notificationChannels.list);
router.get('/notification-channels/cloud-alarm-names', authorize('admin'), notificationChannels.cloudAlarmNames);
router.post('/notification-channels', authorize('admin'), notificationChannels.create);
router.put('/notification-channels/:id', authorize('admin'), validateUUID('id'), notificationChannels.update);
router.delete('/notification-channels/:id', authorize('admin'), validateUUID('id'), notificationChannels.remove);
router.post('/notification-channels/:id/test', authorize('admin'), validateUUID('id'), notificationChannels.test);

module.exports = router;
