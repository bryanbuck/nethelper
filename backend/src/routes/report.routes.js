const express = require('express');
const router = express.Router();
const reportController = require('../controllers/report.controller');
const { authenticate } = require('../middleware/auth.middleware');

router.use(authenticate);

// Rollups over the inventory and its history, for every role. Read-only.
router.get('/', reportController.list);
// The dashboard's status trend; same query as a report. Before /:id.
router.get('/status-days', reportController.statusDays);
// ?period=7d|30d|90d|12m|this-month|last-month|YYYY-MM &site= &group= &vendor= &class=network|watched
router.get('/:id', reportController.run);

module.exports = router;
