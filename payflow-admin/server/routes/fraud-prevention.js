let express = require('express');
let router = express.Router();
const fraudPreventionController = require("../controllers/fraud-prevention.controller")
const verifyToken = require("../middleware/auth")
const {resEncrypt,reqDecrypt} = require("../middleware/crypt");
const { modelWriteGuard } = require("../middleware/genericReadGuard");

router.post('/add', verifyToken,resEncrypt,reqDecrypt,modelWriteGuard,fraudPreventionController.create);
router.post('/delete', verifyToken,resEncrypt,reqDecrypt,modelWriteGuard,fraudPreventionController.delete);
router.post('/getCount', verifyToken,resEncrypt,reqDecrypt,fraudPreventionController.getCount);
router.post('/getMerchantCount', verifyToken,resEncrypt,reqDecrypt,fraudPreventionController.getMerchnatCount);
router.post('/getPayoutMerchantCount', verifyToken,resEncrypt,reqDecrypt,fraudPreventionController.getPayoutMerchnatCount);


module.exports = router;