const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireMerchantAccess, requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

// Mounted at /core/ledger (docs/CONTRACT.md section 13.11). The entries of a payment on the transaction page.
const router = Router();
router.use(authenticate, requireMerchantAccess('ledger'));

router.get('/transactions', requireRole(RoleSets.ALL), controller.listTransactions);

module.exports = router;
