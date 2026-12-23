const { Router } = require('express');

const { MAX_CSV_BYTES } = require('./bins.js');
const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { singleFileUpload } = require('../../middleware/upload.js');
const { MAX_LOGO_BYTES } = require('../../types/paymentMethodMasters.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Payment-method masters (cards, UPI apps, banks, wallets; docs/CONTRACT.md 13.20) and the BIN
 * mapping (13.21). Platform-wide, staff only (panel permission Masters / Payment Methods: view and
 * write super_admin, admin). Mounted at `/core/payment-methods`.
 */
const router = Router();
router.use(authenticate);

// BIN mapping first, so `bins` is never read as a master kind.
router.get('/bins', requireRole(RoleSets.STAFF), controller.listBinRanges);
router.post('/bins', requireRole(RoleSets.STAFF), controller.createBinRange);
router.post(
	'/bins/upload',
	requireRole(RoleSets.STAFF),
	singleFileUpload('file', { maxBytes: MAX_CSV_BYTES }),
	controller.uploadBinRanges
);
router.get('/bins/:binRangeId', requireRole(RoleSets.STAFF), controller.getBinRange);
router.patch('/bins/:binRangeId', requireRole(RoleSets.STAFF), controller.updateBinRange);
router.delete('/bins/:binRangeId', requireRole(RoleSets.STAFF), controller.deleteBinRange);

// Masters. `options` is registered before `/:kind/:paymentMethodId` so it is not read as an id.
router.get('/:kind', requireRole(RoleSets.STAFF), controller.listPaymentMethods);
router.post('/:kind', requireRole(RoleSets.STAFF), controller.createPaymentMethod);
router.get('/:kind/options', requireRole(RoleSets.STAFF), controller.listPaymentMethodOptions);
router.get('/:kind/:paymentMethodId', requireRole(RoleSets.STAFF), controller.getPaymentMethod);
router.patch('/:kind/:paymentMethodId', requireRole(RoleSets.STAFF), controller.updatePaymentMethod);
router.get('/:kind/:paymentMethodId/logo', requireRole(RoleSets.STAFF), controller.getPaymentMethodLogo);
router.put(
	'/:kind/:paymentMethodId/logo',
	requireRole(RoleSets.STAFF),
	singleFileUpload('logo', { maxBytes: MAX_LOGO_BYTES }),
	controller.setPaymentMethodLogo
);
router.delete('/:kind/:paymentMethodId/logo', requireRole(RoleSets.STAFF), controller.removePaymentMethodLogo);

module.exports = router;
