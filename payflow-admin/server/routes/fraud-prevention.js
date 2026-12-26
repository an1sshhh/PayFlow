let express = require('express');
let router = express.Router();
const fraudPreventionController = require("../controllers/fraud-prevention.controller")
const verifyToken = require("../middleware/auth")
const {resEncrypt,reqDecrypt} = require("../middleware/crypt");

router.post('/getMerchantCount', verifyToken,resEncrypt,reqDecrypt,fraudPreventionController.getMerchnatCount);


module.exports = router;