const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

// Mounted at /core/settlements (docs/CONTRACT.md section 13.12). Staff read; only super admins generate.
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.STAFF), controller.listSettlements);
router.post('/generate', requireRole(RoleSets.SUPER), controller.generateSettlement);
router.get('/pending', requireRole(RoleSets.STAFF), controller.getPendingSettlements);
router.get('/:settlementId', requireRole(RoleSets.STAFF), controller.getSettlement);
router.get('/:settlementId/items', requireRole(RoleSets.STAFF), controller.listSettlementItems);

module.exports = router;
