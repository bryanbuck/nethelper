/**
 * Personal API tokens for the MCP server (ROADMAP item 25). Every role may
 * list, create and revoke its own tokens (capped at its own role, never the
 * config class); admins also list everyone's, revoke any and change a token's
 * data classes. The token is returned once, by POST /.
 */
const express = require('express');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { validateApiToken } = require('../middleware/validation.middleware');
const controller = require('../controllers/api-token.controller');

const router = express.Router();
router.use(authenticate);

router.get('/', controller.list);
router.get('/all', authorize('admin'), controller.listAll);
router.post('/', validateApiToken.create, controller.create);
router.patch('/:id/data-classes', authorize('admin'), validateApiToken.setDataClasses, controller.setDataClasses);
router.delete('/:id', validateApiToken.revoke, controller.revoke);

module.exports = router;
