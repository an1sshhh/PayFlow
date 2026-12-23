const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

// Mounted at /core/dashboard (docs/CONTRACT.md section 13.14). Read-only, merchant-scoped.
const router = Router();
router.use(authenticate);

router.get('/overview', requireRole(RoleSets.ALL), controller.getOverview);
router.get('/timeseries', requireRole(RoleSets.ALL), controller.getTimeseries);
router.get('/gateways', requireRole(RoleSets.ALL), controller.getGatewayPerformance);
router.get('/methods', requireRole(RoleSets.ALL), controller.getMethodBreakdown);
router.get('/failures', requireRole(RoleSets.ALL), controller.getFailureBreakdown);
router.get('/system', requireRole(RoleSets.STAFF), controller.getSystemStatus);

module.exports = router;
