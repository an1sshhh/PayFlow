const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole, scopeToMerchantParam } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Merchants and their payment configuration. Mounted at `/core/merchants` (src/app.js).
 *
 * Routes with `:merchantId` use scopeToMerchantParam(): the path names the merchant, and an
 * owner / developer / analyst may only name their own (403 otherwise).
 */
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.ADMIN), controller.listMerchants);
router.post('/', requireRole(RoleSets.ADMIN), controller.createMerchant);

router.get('/:merchantId', requireRole(RoleSets.ALL), scopeToMerchantParam('merchantId'), controller.getMerchant);
router.patch(
	'/:merchantId',
	requireRole(RoleSets.MANAGE),
	scopeToMerchantParam('merchantId'),
	controller.updateMerchant
);
router.patch(
	'/:merchantId/status',
	requireRole(RoleSets.ADMIN),
	scopeToMerchantParam('merchantId'),
	controller.updateMerchantStatus
);

router.get(
	'/:merchantId/settings',
	requireRole(RoleSets.ALL),
	scopeToMerchantParam('merchantId'),
	controller.getSettings
);
router.patch(
	'/:merchantId/settings',
	requireRole(RoleSets.MANAGE),
	scopeToMerchantParam('merchantId'),
	controller.updateSettings
);

module.exports = router;
