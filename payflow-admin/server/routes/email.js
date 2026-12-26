let express = require('express');
let router=express.Router();
let emailController=require('../controllers/email_controller');

const verifyToken = require("../middleware/auth")
const {resEncrypt,reqDecrypt} = require("../middleware/crypt");


router.post("/save",verifyToken,emailController.emailTemp_save)
module.exports = router;