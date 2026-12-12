const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * The audit trail of sensitive actions. Mounted at `/core/activity-logs` (src/app.js).
 * Read-only: entries are written by the services through recordActivity().
 */
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.MANAGE), controller.listActivityLogs);
router.get('/:activityId', requireRole(RoleSets.MANAGE), controller.getActivityLog);

module.exports = router;
