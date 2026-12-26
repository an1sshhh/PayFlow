let express = require('express');
let router = express.Router();
const acquirer_controller = require("../controllers/acquirer_conroller");
const verifyToken = require("../middleware/auth")
const { resEncrypt, reqDecrypt } = require("../middleware/crypt");

router.get("/acquirer/byid", verifyToken, resEncrypt, reqDecrypt, acquirer_controller.acquirer_config);
router.get("/acquirer/byid/:id", verifyToken, resEncrypt, reqDecrypt, acquirer_controller.acquirer_config);
router.get("/acquirer/integration/types", verifyToken, resEncrypt, reqDecrypt, acquirer_controller.getIntegrationTypes);
router.get("/acquirer/integration/payout/types", verifyToken, resEncrypt, reqDecrypt, acquirer_controller.getIntegrationPayoutTypes);
router.post("/acquirer/qr/payment/update", verifyToken, resEncrypt, reqDecrypt, acquirer_controller.qrpaymentupdate);

module.exports = router;