let express = require('express');
let router = express.Router();
let userControl = require("../controllers/users");
let merchant = require("../controllers/merchant_controller");
const verifyToken = require("../middleware/auth");
const { resEncrypt, reqDecrypt } = require("../middleware/crypt");
const { clearAuthCookies, getAuthCookie, getRefreshCookie } = require("../utils/cookieManager");
const { authRateLimiter, passwordResetRateLimiter, sensitiveOperationsRateLimiter } = require("../middleware/rateLimiter");
const { requireEditAccess } = require("../middleware/roleAccessCheck");
const SessionService = require("../services/sessionService");
const UserSession = require("../models/user_session");
const Users = require("../models/user_management");
const AdminLogs = require("../models/adminLogs");

// Apply strict rate limiting to authentication endpoints
router.post("/user/reset/:id", passwordResetRateLimiter, userControl.resetLink)
router.post('/login', resEncrypt, reqDecrypt, userControl.login);
router.post('/refresh-token', userControl.refreshToken);


router.post('/logout', async (req, res) => {
  try {
    // Get token from cookie
    const jwtToken = getAuthCookie(req);

    // Deactivate the session
    if (jwtToken) {
      // Audit: resolve the user from the active session, then log the logout.
      try {
        const session = await UserSession.findOne({ sessionToken: jwtToken });
        if (session) {
          const user = session.userId
            ? await Users.findById(session.userId, { name: 1, role: 1 }).lean()
            : null;
          await AdminLogs.addLogs({
            req,
            module_name: "Authentication",
            module_label: "Authentication",
            module_id: session.userId,
            action: "Logout",
            action_description: `User ${session.email || ''} logged out`,
            status: "Success",
            created_by: session.userId,
            created_by_name: (user && user.name) || session.email || "",
            user_role: (user && user.role) || "",
            is_session: true,
            old_data: JSON.stringify({}),
            new_data: JSON.stringify({ email: session.email })
          });
        }
      } catch (error) {
        console.error("Logout audit log failed:", error.message);
      }

      await SessionService.deactivateSession(jwtToken);
    }

    // Access-token cookie may already be gone (expired); fall back to the
    // refresh cookie so the session row is still marked inactive.
    const refreshCookie = getRefreshCookie(req);
    if (refreshCookie) {
      await UserSession.updateOne(
        { refreshToken: refreshCookie, isActive: true },
        { $set: { isActive: false, revokedAt: new Date(), revokeReason: 'LOGOUT' } }
      );
    }

    // Clear httpOnly cookies
    clearAuthCookies(res);

    res.status(200).json({ status: true, message: 'Logged out successfully' });
  } catch (error) {
    console.error('Error during logout:', error);
    // Still clear cookies even if session deactivation fails
    clearAuthCookies(res);
    res.status(200).json({ status: true, message: 'Logged out successfully' });
  }
});

// Protected routes (session validation applied globally in app.js)
router.get("/verify", verifyToken, resEncrypt, reqDecrypt, userControl.verify);
router.get("/password-status", verifyToken, userControl.passwordStatus);
router.post("/update/password", verifyToken, resEncrypt, reqDecrypt, userControl.changePasswordLink);
router.post("/update/forgotpassword", sensitiveOperationsRateLimiter, reqDecrypt, userControl.changeForgotPasswordLink);
router.get("/update/password/verify/:id", sensitiveOperationsRateLimiter, userControl.verifyPasswordLink);
router.get("/get/side/access", verifyToken, resEncrypt, reqDecrypt, userControl.getSideMenuAccess);
router.get("/get/header/access", verifyToken, resEncrypt, reqDecrypt, userControl.getHeaderMenuAccess);
router.get('/get/access/list', verifyToken, resEncrypt, reqDecrypt, userControl.getAccessList);
router.get('/get/merchantAccess/list', verifyToken, resEncrypt, reqDecrypt, userControl.getMerchantAccessList);
router.get('/get/access/roles', verifyToken, userControl.getRolesList);
router.post("/update/merchantpassword", sensitiveOperationsRateLimiter, reqDecrypt, userControl.changeMerchantPasswordLink);
router.get("/update/merchantpassword/verify/:id", sensitiveOperationsRateLimiter, userControl.verifyMerchantPasswordLink);
// Creates a live merchant and its login, so it needs the same permission as editing one.
router.post('/merchant/new/registration', verifyToken, requireEditAccess('Merchant List'), reqDecrypt, merchant.createMerchant);

// Session management endpoints
router.get('/sessions/active', verifyToken, userControl.getActiveSessions);
router.post('/sessions/revoke/:sessionId', verifyToken, userControl.revokeSession);
router.post('/sessions/revoke-all', verifyToken, userControl.revokeAllSessions);



module.exports = router;