let express = require('express');
let router = express.Router();
const user_management_controller = require("../controllers/user_management_conroller");
const verifyToken = require("../middleware/auth")
const {resEncrypt,reqDecrypt} = require("../middleware/crypt");
const genericReadGuard = require("../middleware/genericReadGuard");
const { requireAccess } = require("../middleware/roleAccessCheck");

router.get("/user_management/byid", verifyToken, requireAccess('User Management'), resEncrypt,reqDecrypt,user_management_controller.user_management_config);
router.get("/user_management/byid/:id", verifyToken, requireAccess('User Management'), resEncrypt,reqDecrypt,user_management_controller.user_management_config);
router.get('/get/:model',verifyToken,resEncrypt,reqDecrypt,genericReadGuard,user_management_controller.list);
router.post('/create', verifyToken, requireAccess('User Management'), resEncrypt,reqDecrypt,user_management_controller.create);
router.post('/list',verifyToken,resEncrypt,reqDecrypt,genericReadGuard.rejectDangerousFilters,genericReadGuard,user_management_controller.list);
router.post('/find/data/byid',verifyToken,resEncrypt,reqDecrypt,genericReadGuard,user_management_controller.findById);
router.put('/update/:model/:id', verifyToken, requireAccess('User Management'), resEncrypt,reqDecrypt,user_management_controller.updateById);
router.post('/filter',verifyToken,resEncrypt,reqDecrypt,genericReadGuard.rejectDangerousFilters,genericReadGuard,user_management_controller.filter);
router.post('/uploadfile',verifyToken,resEncrypt,reqDecrypt,user_management_controller.upoadfile);
router.post("/save_profile", verifyToken, resEncrypt, reqDecrypt, user_management_controller.saveUserProfile);
router.get("/get_profile", verifyToken, resEncrypt, reqDecrypt, user_management_controller.getUserProfile);
router.get("/get_preferences", verifyToken, resEncrypt, reqDecrypt, user_management_controller.getUserPreferences);
router.post("/save_preferences", verifyToken, resEncrypt, reqDecrypt, user_management_controller.saveUserPreferences);
router.post("/save", verifyToken, resEncrypt, reqDecrypt, user_management_controller.saveAccountInformation);
router.get("/get_accountinfo", verifyToken, resEncrypt, reqDecrypt, user_management_controller.getAccountInformation);
module.exports = router;