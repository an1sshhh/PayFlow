const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * The Status Codes master: the platform's own response codes, shown to merchants
 * (docs/CONTRACT.md 13.19). Platform-wide, staff only. No DELETE: a code is suspended instead.
 * Mounted at `/core/status-codes`.
 */
const router = Router();
router.use(authenticate);

// Registered before `/:statusCodeId` so `options` is not read as an id.
router.get('/options', requireRole(RoleSets.STAFF), controller.listStatusCodeOptions);

router.get('/', requireRole(RoleSets.STAFF), controller.listStatusCodes);
router.post('/', requireRole(RoleSets.STAFF), controller.createStatusCode);
router.get('/:statusCodeId', requireRole(RoleSets.STAFF), controller.getStatusCode);
router.patch('/:statusCodeId', requireRole(RoleSets.STAFF), controller.updateStatusCode);

module.exports = router;
