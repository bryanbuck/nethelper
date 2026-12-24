const express = require('express');
const router = express.Router();
const activityController = require('../controllers/activity.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { validateActivity } = require('../middleware/validation.middleware');

router.use(authenticate);

// Fleet-wide device activity, newest first (status changes, restarts, config
// changes, device alerts; port changes on request). Read-only.
router.get('/', validateActivity.list, activityController.list);

// One item (or an alert, for the Alerts page) in detail: what it means, what to
// check, whether it is still so, and related data. Stored data only: no device
// or cloud is contacted.
router.get('/:id', validateActivity.id, activityController.get);

module.exports = router;
