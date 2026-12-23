const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireMerchantAccess, requireRole, requireMerchantScope } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Panel API of the webhook module, mounted at `/core/webhooks` (docs/CONTRACT.md section 13.10).
 * Every role uses them (merchant users only for their own merchant); the gateway callback log
 * is for staff.
 */
const router = Router();
router.use(authenticate, requireMerchantAccess('webhooks'));

router.get('/event-types', requireRole(RoleSets.ALL), controller.listEventTypes);

router.get('/endpoints', requireRole(RoleSets.ALL), controller.listEndpoints);
router.post('/endpoints', requireRole(RoleSets.ALL), requireMerchantScope, controller.createEndpoint);
router.get('/endpoints/:endpointId', requireRole(RoleSets.ALL), controller.getEndpoint);
router.patch('/endpoints/:endpointId', requireRole(RoleSets.ALL), controller.updateEndpoint);
router.delete('/endpoints/:endpointId', requireRole(RoleSets.ALL), controller.deleteEndpoint);
router.post('/endpoints/:endpointId/rotate-secret', requireRole(RoleSets.ALL), controller.rotateEndpointSecret);
router.post('/endpoints/:endpointId/test', requireRole(RoleSets.ALL), controller.sendTestEvent);

router.get('/deliveries', requireRole(RoleSets.ALL), controller.listDeliveries);
router.get('/deliveries/:deliveryId', requireRole(RoleSets.ALL), controller.getDelivery);
router.post('/deliveries/:deliveryId/replay', requireRole(RoleSets.ALL), controller.replayDelivery);

router.get('/inbound-events', requireRole(RoleSets.STAFF), controller.listInboundEvents);

module.exports = router;
