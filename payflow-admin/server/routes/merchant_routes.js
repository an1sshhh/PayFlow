// server/routes/merchant_routes.js
'use strict';

const express     = require('express');
const router      = express.Router();
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const { requireAccess } = require('../middleware/roleAccessCheck');
const merchantRouteCtrl = require('../controllers/merchant_route_controller');

// GET /list — read-only, requires View on Merchant Routes
router.get('/list',    verifyToken, requireAccess('Merchant Routes'), resEncrypt, reqDecrypt, merchantRouteCtrl.list);
// POST /create — write, requires View on Merchant Routes (guard checks access flag)
router.post('/create', verifyToken, requireAccess('Merchant Routes'), reqDecrypt, resEncrypt, merchantRouteCtrl.create);
// PATCH /:id — write
router.patch('/:id',   verifyToken, requireAccess('Merchant Routes'), reqDecrypt, resEncrypt, merchantRouteCtrl.update);

module.exports = router;
