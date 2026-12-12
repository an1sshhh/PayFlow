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

router.get('/', requireRole(RoleSets.MANAGE), controller.listUsers);
router.post('/', requireRole(RoleSets.MANAGE), controller.createUser);
router.get('/:userId', requireRole(RoleSets.MANAGE), controller.getUser);
router.patch('/:userId', requireRole(RoleSets.MANAGE), controller.updateUser);
router.post('/:userId/reset-password', requireRole(RoleSets.MANAGE), controller.resetPassword);
router.delete('/:userId', requireRole(RoleSets.MANAGE), controller.deleteUser);

module.exports = router;
