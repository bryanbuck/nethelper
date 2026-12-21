const express = require('express');
const router = express.Router();
const checkController = require('../controllers/check.controller');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { validateChecks } = require('../middleware/validation.middleware');

router.use(authenticate);

// Service checks (constants/checks.js): every role reads; operators and
// admins add, change, test and run them. Body fields are checked by the
// service (services/checks/check.service.js normalize()).
router.get('/', validateChecks.list, checkController.list);

// Run an unsaved check once (the form's Test button); saves nothing.
router.post('/test', authorize('admin', 'operator'), validateChecks.body, checkController.test);
router.post('/', authorize('admin', 'operator'), validateChecks.body, checkController.create);
// One action on several checks: { ids, action: pause|resume|alerts-on|alerts-off|run|delete }.
router.post('/bulk', authorize('admin', 'operator'), checkController.bulk);

router.get('/:checkId', validateChecks.id, checkController.get);
// Hourly results and latency (range=24h|7d|30d|90d).
router.get('/:checkId/history', validateChecks.id, checkController.history);
router.put('/:checkId', authorize('admin', 'operator'), validateChecks.id, validateChecks.body, checkController.update);
router.delete('/:checkId', authorize('admin', 'operator'), validateChecks.id, checkController.remove);
router.post('/:checkId/run', authorize('admin', 'operator'), validateChecks.id, checkController.run);

module.exports = router;
