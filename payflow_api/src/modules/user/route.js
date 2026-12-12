const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Panel users of a merchant (and, for admins, of the platform). Mounted at `/core/users`
 * (src/app.js). Owners and admins only; the service keeps an owner inside their own merchant.
 */
const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.STAFF), controller.listUsers);
router.post('/', requireRole(RoleSets.STAFF), controller.createUser);
router.get('/:userId', requireRole(RoleSets.STAFF), controller.getUser);
router.patch('/:userId', requireRole(RoleSets.STAFF), controller.updateUser);
router.post('/:userId/reset-password', requireRole(RoleSets.STAFF), controller.resetPassword);
router.delete('/:userId', requireRole(RoleSets.STAFF), controller.deleteUser);

module.exports = router;
