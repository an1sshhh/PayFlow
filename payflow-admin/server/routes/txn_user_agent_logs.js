// server/routes/txn_user_agent_logs.js — Masters → User-Agent Logs
'use strict';

const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const { requireAccess, hasMenuAction } = require('../middleware/roleAccessCheck');
const controller = require('../controllers/txn_user_agent_logs.controller');

const PAGE = 'User-Agent Logs';

/** Requires one of `actions` (e.g. "Delete") on this page; superusers pass. */
function requireAction(action) {
    return async function (req, res, next) {
        try {
            if (await hasMenuAction(req.user && req.user.id, PAGE, [action])) return next();
            return res.status(403).json({
                status: false,
                message: `You do not have permission to ${action.toLowerCase()} user-agent logs`,
                code: 'ACCESS_DENIED',
            });
        } catch (err) {
            console.error('[txn_user_agent_logs] permission check failed:', err.message);
            return res.status(500).json({ status: false, message: 'Internal server error' });
        }
    };
}

const pageAccess = requireAccess(PAGE);

router.post('/list', verifyToken, pageAccess, resEncrypt, reqDecrypt, controller.list);
router.get('/options', verifyToken, pageAccess, resEncrypt, reqDecrypt, controller.options);
router.post('/export', verifyToken, pageAccess, requireAction('Export'), resEncrypt, reqDecrypt, controller.exportRows);
router.post('/delete', verifyToken, pageAccess, requireAction('Delete'), resEncrypt, reqDecrypt, controller.remove);
router.post('/delete-matching', verifyToken, pageAccess, requireAction('Delete'), resEncrypt, reqDecrypt, controller.removeMatching);

module.exports = router;
