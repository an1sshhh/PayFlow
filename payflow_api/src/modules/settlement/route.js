const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

// Mounted at /core/settlements (docs/CONTRACT.md section 13.12). Admin only.
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.ADMIN), controller.listSettlements);
router.post('/generate', requireRole(RoleSets.ADMIN), controller.generateSettlement);
router.get('/pending', requireRole(RoleSets.ADMIN), controller.getPendingSettlements);
router.get('/:settlementId', requireRole(RoleSets.ADMIN), controller.getSettlement);
router.get('/:settlementId/items', requireRole(RoleSets.ADMIN), controller.listSettlementItems);

module.exports = router;
