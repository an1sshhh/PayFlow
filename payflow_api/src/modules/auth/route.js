const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { authRateLimiter, loginAccountRateLimiter } = require('../../middleware/rateLimiter.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

/**
 * Panel authentication. Mounted at `/core/auth` (src/app.js).
 *
 * register / login / refresh are public and carry the strict auth rate limiter (per IP); login also
 * carries the per-account limiter (failed sign-ins per email, from any IP). The other routes need
 * a valid access token.
 */
const router = Router();

router.post('/register', authRateLimiter, controller.register);
router.post('/login', authRateLimiter, loginAccountRateLimiter, controller.login);
router.post('/refresh', authRateLimiter, controller.refresh);

router.post('/logout', authenticate, requireRole(RoleSets.ALL), controller.logout);
router.get('/me', authenticate, requireRole(RoleSets.ALL), controller.me);
router.post('/change-password', authenticate, requireRole(RoleSets.ALL), controller.changePassword);

module.exports = router;
