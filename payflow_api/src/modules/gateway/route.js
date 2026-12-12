const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Gateway registry (acquirers), health, circuit breaker and metrics
 * (docs/CONTRACT.md 13.6). Gateways are platform-wide: everybody reads, only admins change.
 * Mounted at `/core/gateways`.
 */
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.ALL), controller.listGateways);
router.get('/:gatewayCode', requireRole(RoleSets.ALL), controller.getGateway);
router.patch('/:gatewayCode', requireRole(RoleSets.ADMIN), controller.updateGateway);
router.post('/:gatewayCode/health-check', requireRole(RoleSets.ADMIN), controller.runHealthCheck);
router.post('/:gatewayCode/circuit/reset', requireRole(RoleSets.ADMIN), controller.resetCircuit);
router.get('/:gatewayCode/metrics', requireRole(RoleSets.ALL), controller.getMetrics);
router.get('/:gatewayCode/downtimes', requireRole(RoleSets.ALL), controller.listDowntimes);
router.get('/:gatewayCode/transactions', requireRole(RoleSets.ADMIN), controller.listTransactions);

module.exports = router;
