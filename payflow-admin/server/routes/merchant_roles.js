// server/routes/merchant_roles.js
'use strict';

const express     = require('express');
const router      = express.Router();
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const { requireAccess } = require('../middleware/roleAccessCheck');
const merchantRoleCtrl = require('../controllers/merchant_role_controller');

router.get('/list',         verifyToken, requireAccess('Merchant Roles'), resEncrypt, reqDecrypt, merchantRoleCtrl.list);
router.post('/create',      verifyToken, requireAccess('Merchant Roles'), reqDecrypt, resEncrypt, merchantRoleCtrl.create);
router.patch('/:id',        verifyToken, requireAccess('Merchant Roles'), reqDecrypt, resEncrypt, merchantRoleCtrl.update);
router.delete('/:id',       verifyToken, requireAccess('Merchant Roles'), reqDecrypt, resEncrypt, merchantRoleCtrl.remove);
router.get('/:id/in-use',   verifyToken, requireAccess('Merchant Roles'), resEncrypt, reqDecrypt, merchantRoleCtrl.checkInUse);

module.exports = router;
