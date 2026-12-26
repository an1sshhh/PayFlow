let express = require('express');
let router = express.Router();
const coupon_management_controller = require("../controllers/coupon_controller");
const verifyToken = require("../middleware/auth")
const {resEncrypt,reqDecrypt} = require("../middleware/crypt");


router.post('/create',verifyToken,resEncrypt,reqDecrypt,coupon_management_controller.create);
router.get('/assets/image/coupon/:id',coupon_management_controller.fetchLogo);

router.post('/create_whitelabel',verifyToken,resEncrypt,reqDecrypt,coupon_management_controller.createWhitelabel);
router.get('/assets/image/whitelabel/:id',coupon_management_controller.fetchWhitelabel);



module.exports = router;