const express = require('express');
const router = express.Router();
const systemController = require('../controllers/system.controller');
const { authenticate, authorize } = require('../middleware/auth.middleware');

router.use(authenticate);

// System Status page: process, queues, database, Redis, usage (admin only).
// Live updates come over the socket (subscribe:system-status).
router.get('/', authorize('admin'), systemController.status);

// Hourly trends past the hour the page keeps in memory: one cloud integration's
// API calls (kind=cloud, key=<integration id>|env) or one recurring job's runs
// (kind=job, key=<job name>); range 24h|7d|30d|90d.
router.get('/history', authorize('admin'), systemController.history);

// Update check: is a newer release out? (admin only; the upgrade itself is a
// command on the host, never something the app does)
router.get('/update', authorize('admin'), systemController.update);
router.post('/update/check', authorize('admin'), systemController.checkUpdate);

module.exports = router;
