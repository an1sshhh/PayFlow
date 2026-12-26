// server/routes/admin_menu.js
'use strict';

const express     = require('express');
const router      = express.Router();
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const { requireAccess } = require('../middleware/roleAccessCheck');
const controller  = require('../controllers/admin_menu_controller');

router.get('/list',   verifyToken, requireAccess('Admin Menu'), resEncrypt, reqDecrypt, controller.list);
router.post('/create', verifyToken, requireAccess('Admin Menu'), reqDecrypt, resEncrypt, controller.create);
router.patch('/:id',  verifyToken, requireAccess('Admin Menu'), reqDecrypt, resEncrypt, controller.update);

module.exports = router;
