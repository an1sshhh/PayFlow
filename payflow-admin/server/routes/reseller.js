let express = require('express');
let router = express.Router();
const auth = require("../middleware/auth");
const reseller_controller = require("../controllers/reseller_controller");
const verifyToken = require("../middleware/auth")
const {resEncrypt,reqDecrypt} = require("../middleware/crypt");

router.get("/reseller/byid", verifyToken,resEncrypt,reqDecrypt,reseller_controller.reseller_config);
router.get("/reseller/byid/:id", verifyToken,resEncrypt,reqDecrypt,reseller_controller.reseller_config);
router.get("/reseller/getResellerList", verifyToken,resEncrypt,reqDecrypt,reseller_controller.getResellerList);

module.exports = router;
