const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole, requireMerchantScope } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * API keys of the merchant server API. Mounted at `/core/api-keys` (src/app.js).
 * Admins, owners and developers; analysts have no access to credentials.
 */
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.ALL), controller.listApiKeys);
router.post('/', requireRole(RoleSets.ALL), requireMerchantScope, controller.createApiKey);
router.post('/:keyId/rotate', requireRole(RoleSets.ALL), controller.rotateApiKey);
router.delete('/:keyId', requireRole(RoleSets.ALL), controller.revokeApiKey);

module.exports = router;
