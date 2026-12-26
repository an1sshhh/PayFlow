/**
 * Report Config - template routes
 * Mounted at /api/reports/templates
 *
 * Reading templates only needs a session: the Payment Transaction Report page lists them for its
 * filter. Changing them needs access to the "Report Config" menu item (admins always pass).
 */

const express = require('express');
const router = express.Router();

const controller = require('../controllers/report-template.controller');
const verifyToken = require('../../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../../middleware/crypt');
const { requireAccess } = require('../../middleware/roleAccessCheck');

const REPORT_CONFIG_MENU = 'Report Config';

router.get('/', verifyToken, resEncrypt, reqDecrypt, controller.list);
// Binary download: no response encryption (same as the Excel export).
router.post('/export', verifyToken, reqDecrypt, controller.exportReport);
router.post('/sections', verifyToken, resEncrypt, reqDecrypt, controller.sections);
router.post('/summaries', verifyToken, resEncrypt, reqDecrypt, controller.summaries);
router.get('/fields', verifyToken, resEncrypt, reqDecrypt, controller.fields);
router.get('/catalog', verifyToken, requireAccess(REPORT_CONFIG_MENU), resEncrypt, reqDecrypt, controller.catalog);
router.get('/byid/:id', verifyToken, requireAccess(REPORT_CONFIG_MENU), resEncrypt, reqDecrypt, controller.getById);
router.post('/create', verifyToken, requireAccess(REPORT_CONFIG_MENU), resEncrypt, reqDecrypt, controller.create);
router.put('/update/:id', verifyToken, requireAccess(REPORT_CONFIG_MENU), resEncrypt, reqDecrypt, controller.update);
router.delete('/delete/:id', verifyToken, requireAccess(REPORT_CONFIG_MENU), resEncrypt, reqDecrypt, controller.remove);

module.exports = router;
