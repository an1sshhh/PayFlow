// server/routes/acquirer_status_responses.js — Masters → Acquirer Status Responses
'use strict';

const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const { requireAccess, hasMenuAction } = require('../middleware/roleAccessCheck');
const controller = require('../controllers/acquirer_status_responses.controller');

const PAGE = 'Acquirer Status Responses';

/** Requires `action` (e.g. "Delete") on this page; superusers pass. */
function requireAction(action) {
    return async function (req, res, next) {
        try {
            if (await hasMenuAction(req.user && req.user.id, PAGE, [action])) return next();
            return res.status(403).json({
                status: false,
                message: `You do not have permission to ${action.toLowerCase()} acquirer status responses`,
                code: 'ACCESS_DENIED',
            });
        } catch (err) {
            console.error('[acquirer_status_responses] permission check failed:', err.message);
            return res.status(500).json({ status: false, message: 'Internal server error' });
        }
    };
}

const pageAccess = requireAccess(PAGE);

router.post('/list', verifyToken, pageAccess, resEncrypt, reqDecrypt, controller.list);
router.get('/options', verifyToken, pageAccess, resEncrypt, reqDecrypt, controller.options);
// "/get" so the central activity audit treats it as a read (the page's View beacon covers it).
router.post('/get', verifyToken, pageAccess, resEncrypt, reqDecrypt, controller.getOne);
router.post('/export', verifyToken, pageAccess, requireAction('Export'), resEncrypt, reqDecrypt, controller.exportRows);
router.post('/delete', verifyToken, pageAccess, requireAction('Delete'), resEncrypt, reqDecrypt, controller.remove);
router.post('/delete-matching', verifyToken, pageAccess, requireAction('Delete'), resEncrypt, reqDecrypt, controller.removeMatching);

module.exports = router;
