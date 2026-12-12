const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole, requireMerchantScope } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Panel API of the webhook module, mounted at `/core/webhooks` (docs/CONTRACT.md section 13.10).
 * Reads are open to every role; changes need admin / owner / developer; the gateway callback log
 * is for admins.
 */
const router = Router();
router.use(authenticate);

router.get('/event-types', requireRole(RoleSets.ALL), controller.listEventTypes);

router.get('/endpoints', requireRole(RoleSets.ALL), controller.listEndpoints);
router.post('/endpoints', requireRole(RoleSets.WRITE), requireMerchantScope, controller.createEndpoint);
router.get('/endpoints/:endpointId', requireRole(RoleSets.ALL), controller.getEndpoint);
router.patch('/endpoints/:endpointId', requireRole(RoleSets.WRITE), controller.updateEndpoint);
router.delete('/endpoints/:endpointId', requireRole(RoleSets.WRITE), controller.deleteEndpoint);
router.post('/endpoints/:endpointId/rotate-secret', requireRole(RoleSets.WRITE), controller.rotateEndpointSecret);
router.post('/endpoints/:endpointId/test', requireRole(RoleSets.WRITE), controller.sendTestEvent);

router.get('/deliveries', requireRole(RoleSets.ALL), controller.listDeliveries);
router.get('/deliveries/:deliveryId', requireRole(RoleSets.ALL), controller.getDelivery);
router.post('/deliveries/:deliveryId/replay', requireRole(RoleSets.WRITE), controller.replayDelivery);

router.get('/inbound-events', requireRole(RoleSets.ADMIN), controller.listInboundEvents);

module.exports = router;
