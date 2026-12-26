const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { createRateLimiter } = require('../../middleware/rateLimiter.js');
const { requireMerchantAccess, requireRole, scopeToMerchantParam } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Merchants and their payment configuration. Mounted at `/core/merchants` (src/app.js).
 *
 * Routes with `:merchantId` use scopeToMerchantParam(): the path names the merchant, and an
 * merchant user may only name their own (403 otherwise).
 */
const router = Router();

// Views of merchant secrets per staff user, whichever merchants and addresses they come from.
const revealRateLimiter = createRateLimiter({
	name: 'merchant_secret_reveal',
	max: 20,
	windowMs: 15 * 60 * 1000,
	keyGenerator: (req) => req.user.id,
});

router.use(authenticate, requireMerchantAccess('settings'));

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
	'/:merchantId/credentials/reveal',
	requireRole(RoleSets.STAFF),
	revealRateLimiter,
	scopeToMerchantParam('merchantId'),
	controller.revealSecret
);

// The merchant's acquirer list (title, priority, status, credentials, permissions): staff only,
// secrets never returned. Saved whole.
router.get(
	'/:merchantId/acquirers',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.listAcquirers
);
router.put(
	'/:merchantId/acquirers',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.replaceAcquirers
);

// The merchant's payment methods (Bank Services): staff only, stored only (the hosted checkout
// narrows the acquirer's page with them; payment creation and routing do not read them).
router.get(
	'/:merchantId/payment-methods',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.getPaymentMethods
);
router.put(
	'/:merchantId/payment-methods',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.replacePaymentMethods
);

// The merchant's risk controls (Velocity & Monitoring): staff only, each object saved whole.
// Payment creation enforces them before routing (docs/CONTRACT.md 8.9).
router.get(
	'/:merchantId/monitoring-rules',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.getMonitoringRules
);
router.put(
	'/:merchantId/monitoring-rules',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.replaceMonitoringRules
);
router.get(
	'/:merchantId/velocity-limits',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.getVelocityLimits
);
router.put(
	'/:merchantId/velocity-limits',
	requireRole(RoleSets.STAFF),
	scopeToMerchantParam('merchantId'),
	controller.replaceVelocityLimits
);

module.exports = router;
