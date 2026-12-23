const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireMerchantAccess, requireRole, requireMerchantScope } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

// Mounted at /core/ledger (docs/CONTRACT.md section 13.11). Read-only.
const router = Router();
router.use(authenticate, requireMerchantAccess('ledger'));

router.get('/accounts', requireRole(RoleSets.ALL), controller.listAccounts);
router.get('/accounts/:accountId', requireRole(RoleSets.ALL), controller.getAccount);
router.get('/accounts/:accountId/entries', requireRole(RoleSets.ALL), controller.listAccountEntries);
router.get('/transactions', requireRole(RoleSets.ALL), controller.listTransactions);
router.get('/transactions/:transactionId', requireRole(RoleSets.ALL), controller.getTransaction);
router.get('/balance', requireRole(RoleSets.ALL), requireMerchantScope, controller.getBalance);
router.get('/trial-balance', requireRole(RoleSets.STAFF), controller.getTrialBalance);

module.exports = router;
