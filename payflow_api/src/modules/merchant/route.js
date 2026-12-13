const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole, scopeToMerchantParam } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Merchants and their payment configuration. Mounted at `/core/merchants` (src/app.js).
 *
 * Routes with `:merchantId` use scopeToMerchantParam(): the path names the merchant, and an
 * merchant user may only name their own (403 otherwise).
 */
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.STAFF), controller.listMerchants);
router.post('/', requireRole(RoleSets.STAFF), controller.createMerchant);

router.get('/:merchantId', requireRole(RoleSets.ALL), scopeToMerchantParam('merchantId'), controller.getMerchant);
router.patch(
	'/:merchantId',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.updateMerchant
);
router.patch(
	'/:merchantId/status',
	requireRole(RoleSets.STAFF),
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
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.updateSettings
);

router.get(
	'/:merchantId/credentials',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.getCredentials
);
router.post(
	'/:merchantId/credentials/regenerate',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.regenerateCredentials
);

// The merchant's own acquirer credentials (spec §8): staff only, secrets never returned.
router.get(
	'/:merchantId/gateway-credentials',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.listGatewayCredentials
);
router.put(
	'/:merchantId/gateway-credentials/:gatewayCode',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.saveGatewayCredentials
);
router.patch(
	'/:merchantId/gateway-credentials/:gatewayCode',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.updateGatewayCredentialStatus
);
router.delete(
	'/:merchantId/gateway-credentials/:gatewayCode',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.removeGatewayCredentials
);

module.exports = router;
