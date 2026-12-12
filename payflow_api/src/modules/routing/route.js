const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole, requireMerchantScope } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Smart routing: merchant routing rules and the routing simulator (docs/CONTRACT.md 13.7).
 * Mounted at `/core/routing`.
 */
const router = Router();
router.use(authenticate);

router.get('/strategies', requireRole(RoleSets.STAFF), controller.listRoutingStrategies);
router.post('/simulate', requireRole(RoleSets.STAFF), requireMerchantScope, controller.simulateRouting);

router.get('/rules', requireRole(RoleSets.STAFF), controller.listRoutingRules);
router.post('/rules', requireRole(RoleSets.STAFF), controller.createRoutingRule);
router.get('/rules/:ruleId', requireRole(RoleSets.STAFF), controller.getRoutingRule);
router.patch('/rules/:ruleId', requireRole(RoleSets.STAFF), controller.updateRoutingRule);
router.delete('/rules/:ruleId', requireRole(RoleSets.STAFF), controller.deleteRoutingRule);

module.exports = router;
