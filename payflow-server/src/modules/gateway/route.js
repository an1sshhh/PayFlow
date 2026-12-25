const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Gateway registry (acquirers), health, circuit breaker and metrics
 * (docs/CONTRACT.md 13.6), each gateway's status mapping and the integration info of the registered
 * clients, and each gateway's services (methods, banks, wallets). Gateways are platform-wide: staff read; only super admins change; `GET /options` (code, name, enabled) is open to every role.
 * Mounted at `/core/gateways`.
 */
const router = Router();
router.use(authenticate);

// Registered before `/:gatewayCode` so `options` and `integrations` are not read as gateway codes.
router.get('/options', requireRole(RoleSets.ALL), controller.listGatewayOptions);
router.get('/integrations', requireRole(RoleSets.STAFF), controller.listIntegrations);

router.get('/', requireRole(RoleSets.STAFF), controller.listGateways);
// Creates a credentials-only acquirer (field definitions and merchants' values; never payments).
router.post('/', requireRole(RoleSets.SUPER), controller.createGateway);
router.get('/:gatewayCode', requireRole(RoleSets.STAFF), controller.getGateway);
router.patch('/:gatewayCode', requireRole(RoleSets.SUPER), controller.updateGateway);
router.post('/:gatewayCode/health-check', requireRole(RoleSets.SUPER), controller.runHealthCheck);
router.post('/:gatewayCode/circuit/reset', requireRole(RoleSets.SUPER), controller.resetCircuit);
router.get('/:gatewayCode/metrics', requireRole(RoleSets.STAFF), controller.getMetrics);
router.get('/:gatewayCode/downtimes', requireRole(RoleSets.STAFF), controller.listDowntimes);
router.get('/:gatewayCode/transactions', requireRole(RoleSets.STAFF), controller.listTransactions);
router.get('/:gatewayCode/status-mapping', requireRole(RoleSets.STAFF), controller.getStatusMapping);
router.put('/:gatewayCode/status-mapping', requireRole(RoleSets.SUPER), controller.replaceStatusMapping);
router.get('/:gatewayCode/services', requireRole(RoleSets.STAFF), controller.getServices);
router.put('/:gatewayCode/services', requireRole(RoleSets.SUPER), controller.replaceServices);

module.exports = router;
