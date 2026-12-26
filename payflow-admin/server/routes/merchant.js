let express = require('express');
let router = express.Router();
const auth = require("../middleware/auth");
const merchant_controller = require("../controllers/merchant_controller");
const verifyToken = require("../middleware/auth")
const { resEncrypt, reqDecrypt } = require("../middleware/crypt");
const { merchantSecretRedactor, modelWriteGuard } = require("../middleware/genericReadGuard");
const { sensitiveOperationsRateLimiter } = require("../middleware/rateLimiter");
const { requireEditAccess } = require("../middleware/roleAccessCheck");
const { hasMenuAction } = require("../middleware/roleAccessCheck");

/** Same gate the Velocity & Monitoring page uses for its Add/Edit buttons: "Edit" on Merchant List. */
async function requireMerchantEdit(req, res, next) {
    try {
        if (await hasMenuAction(req.user && req.user.id, 'Merchant List', ['Edit'])) return next();
        return res.status(403).json({
            status: false,
            message: 'You do not have permission to edit merchants',
            code: 'ACCESS_DENIED'
        });
    } catch (err) {
        console.error('[merchant routes] permission check failed:', err.message);
        return res.status(500).json({ status: false, message: 'Internal server error' });
    }
}

router.get("/merchant/byid", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.merchant_config);
router.get("/merchant/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.merchant_config);
router.get("/key/document/:id/:code", verifyToken, merchant_controller.getKYCdocument);
router.post("/reject/new/request", verifyToken, resEncrypt, reqDecrypt, merchant_controller.rejectMerchant);
router.post("/approve/new/request", verifyToken, resEncrypt, reqDecrypt, merchant_controller.approveMerchant);
// Public: merchant/terminal logos may be shown on the hosted checkout (no admin session).
router.get('/assets/image/merchant/:id', merchant_controller.fetchLogo);
router.post("/logo/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.updateMerchantLogo);
router.get("/merchant/getMerchantList", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getMerchantList);
router.get("/getPgpMerchantList", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getPgpMerchantList);
router.get("/test/booking/:id", verifyToken, merchant_controller.testBooking);
router.get("/test/booking/default-payload/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getTestBookingDefaultPayload);
router.post("/test/booking/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.testBookingWithCustomPayload);
router.get("/test/confirmation/:id", verifyToken, merchant_controller.confirmation);
router.get("/callback/confirmation/:id", merchant_controller.confirmation);
router.post("/merchant/refund", verifyToken, sensitiveOperationsRateLimiter, resEncrypt, reqDecrypt, merchant_controller.refundOrder);
router.get("/merchant/refund/byid/:transid", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.refundOrderDetails);
router.get("/merchant_name/byid", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getMerchantName);
router.get("/merchant_name/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getMerchantName);
router.get("/payin_data/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.payin_merchant_data);
router.get("/basic/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.basicDetails);
router.get("/services/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.serviceDetails);
router.get("/acquirer/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.acquirerDetails);
router.get("/others/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.otherDetails);
router.get("/velocity/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.velocityMonitoring);
router.get("/routingrules/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.smartRouting);

// TXN email notification settings
router.get("/txn-notifications/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getTxnEmailNotifications);
router.put("/txn-notifications/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.updateTxnEmailNotifications);
router.get("/txn-email-logs/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getTxnEmailLogs);

// GA4 Analytics tags
router.get("/ga4-tags/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getGa4Tags);
router.put("/ga4-tags/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.updateGa4Tags);

// MCP Access: dedicated routes (not /base/create) so the server resolves mid, validates tools and sets updated_by.
// The PUT also enforces the "Edit" permission server-side, since it grants agents the ability to move money.
router.get("/mcp-access/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getMcpAccess);
router.put("/mcp-access/byid/:id", verifyToken, requireEditAccess('Merchant List'), resEncrypt, reqDecrypt, merchant_controller.updateMcpAccess);
// Per-merchant MCP token. POST generates one (name + scopes) or regenerates the active one, and returns the token in
// that response. It can be shown again through /key/reveal. A token's name is fixed; its scopes can be edited.
router.post("/mcp-access/byid/:id/key", verifyToken, requireEditAccess('Merchant List'), sensitiveOperationsRateLimiter, resEncrypt, reqDecrypt, merchant_controller.issueMcpKey);
router.post("/mcp-access/byid/:id/key/revoke", verifyToken, requireEditAccess('Merchant List'), sensitiveOperationsRateLimiter, resEncrypt, reqDecrypt, merchant_controller.revokeMcpKey);
// Show the active token again (POST, not GET: it is audited and returns a secret). Edit permission, like generating it.
router.post("/mcp-access/byid/:id/key/reveal", verifyToken, requireEditAccess('Merchant List'), sensitiveOperationsRateLimiter, resEncrypt, reqDecrypt, merchant_controller.revealMcpKey);
// Change which tools the active token covers; the token itself does not change.
router.put("/mcp-access/byid/:id/key/scopes", verifyToken, requireEditAccess('Merchant List'), sensitiveOperationsRateLimiter, resEncrypt, reqDecrypt, merchant_controller.updateMcpKeyScopes);

// Token config (saved through /base/create like the other merchant tabs)
router.get("/token-config/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getTokenConfig);

// Terminals (same "terminals" collection the merchant panel manages)
router.get("/terminals/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getMerchantTerminals);
router.post("/terminals/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.saveMerchantTerminal);
router.get('/assets/image/terminal/:id', merchant_controller.fetchTerminalLogo); // public, see fetchLogo

// Velocity & Monitoring → Block Terminal Refund. The write path has no "/byid" segment on
// purpose: activityAudit treats "/byid" as a read and would not log the block/unblock.
router.get("/terminals/refund-block/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getTerminalRefundBlocks);
router.post("/terminals/refund-block/:id", verifyToken, requireMerchantEdit, resEncrypt, reqDecrypt, merchant_controller.setTerminalRefundBlock);

// Internal, temporary switch: skip the status API's STATUS_CHECK_LIMIT for this merchant. Edit permission on Merchant List.
router.put("/skip-status-check-rate-limit/byid/:id", verifyToken, requireMerchantEdit, resEncrypt, reqDecrypt, merchant_controller.setSkipStatusCheckRateLimit);







router.get("/payout_data/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.payout_merchant_data);
router.get("/pay_data/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.pay_merchant_data);
router.get("/merchant/by_parentid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.merchant_acquirer_data);
router.post("/merchant/updateAcquirers", verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, merchant_controller.merchantUpdate);
router.post("/merchant/updateCurrencies", verifyToken, resEncrypt, reqDecrypt, modelWriteGuard, merchant_controller.updateAllowedCurrencies);
router.get("/merchant_currencies/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.merchant_currencies);
router.get("/whitelabel/getWhitelabelList", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.getWhitelist);
router.get("/merchant_onboard/byid", verifyToken, merchant_controller.merchant_registration_data);
router.get("/merchant_onboard/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchantSecretRedactor, merchant_controller.merchant_registration_data);
router.post('/merchant/documents_by_type', verifyToken, resEncrypt, reqDecrypt, merchant_controller.findByCategoryType);
router.get('/assets/image/new_merchant/:id', verifyToken, merchant_controller.fetchMerchantLogo);
router.post("/merchant/updateApproveRequests", verifyToken, resEncrypt, reqDecrypt, merchant_controller.updateMerchantRequests);
router.get('/assets/image/merchant/document/:regid/:docid', verifyToken, merchant_controller.fetchDocumentLogo);

router.get("/merchant_approved/byid", verifyToken, merchant_controller.merchant_approved_data);
router.get("/merchant_approved/byid/:id", verifyToken, merchant_controller.merchant_approved_data);

module.exports = router;