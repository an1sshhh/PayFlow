'use strict';

/**
 * Guard for generic, model-named READ endpoints (/base/list, /base/filter,
 * /base/find/data/byid, /base/get/:model, /base/get/info and the
 * /user_management equivalents).
 *
 *  - 403 unless the user may read the named collection (utils/modelPolicy).
 *  - For collections with secret fields (merchant keys, terminal API keys),
 *    strips those fields from the response unless the user has the page
 *    permission that manages them.
 *
 * Mount AFTER resEncrypt and reqDecrypt: it needs the decrypted body (model
 * name) and must redact the response object before resEncrypt encrypts it.
 */
const { assertModelReadAccess, responseRedactor } = require('../utils/modelPolicy');

module.exports = async function genericReadGuard(req, res, next) {
    try {
        const modelName = (req.params && req.params.model) || (req.body && req.body.model);
        if (!modelName || typeof modelName !== 'string') return next();

        await assertModelReadAccess(req, modelName);

        const redact = await responseRedactor(req, modelName);
        if (redact) {
            const send = res.send.bind(res);
            const json = res.json.bind(res);
            res.json = (body) => json(body && typeof body === 'object' ? redact(body) : body);
            res.send = (body) => send(body && typeof body === 'object' && !Buffer.isBuffer(body) ? redact(body) : body);
        }
        return next();
    } catch (err) {
        const status = err && err.status === 403 ? 403 : 500;
        return res.status(status).json({
            status: false,
            message: status === 403 ? err.message : 'Unable to check access',
            code: status === 403 ? 'ACCESS_DENIED' : undefined
        });
    }
};

/**
 * Fixed-collection variant for routes that always return merchant data
 * (merchant.js). Strips merchant secrets and terminal API keys for users
 * without the "Merchant List" permission. Mount after resEncrypt/reqDecrypt.
 */
module.exports.merchantSecretRedactor = async function merchantSecretRedactor(req, res, next) {
    try {
        const { REDACT, redactKeys } = require('../utils/modelPolicy');
        const { hasMenuAccess } = require('./roleAccessCheck');
        if (await hasMenuAccess(req.user && req.user.id, 'Merchant List')) return next();
        const pattern = new RegExp(`${REDACT.merchant.keyPattern.source}|^api_key$`, 'i');
        const redact = (body) => redactKeys(JSON.parse(JSON.stringify(body)), pattern);
        const send = res.send.bind(res);
        const json = res.json.bind(res);
        res.json = (body) => json(body && typeof body === 'object' ? redact(body) : body);
        res.send = (body) => send(body && typeof body === 'object' && !Buffer.isBuffer(body) ? redact(body) : body);
        return next();
    } catch (err) {
        return res.status(500).json({ status: false, message: 'Unable to check access' });
    }
};

/**
 * Write-side counterpart for routes whose handler writes to a collection named
 * in the request (params.model / body.model). Applies the same WRITE_ACCESS
 * policy as /base/create so no generic route can bypass it.
 * Mount after reqDecrypt.
 */
module.exports.modelWriteGuard = async function modelWriteGuard(req, res, next) {
    try {
        const modelName = (req.params && req.params.model) || (req.body && req.body.model) || (req.query && req.query.model);
        if (!modelName || typeof modelName !== 'string') return next();
        const { loadModel } = require('../utils/modelLoader');
        const { assertModelWriteAccess } = require('../utils/modelPolicy');
        loadModel(modelName); // rejects secret collections / bad names early
        await assertModelWriteAccess(req, modelName);
        return next();
    } catch (err) {
        const status = err && (err.status === 403 || err.status === 400) ? err.status : 500;
        return res.status(status).json({ status: false, message: status === 500 ? 'Unable to check access' : err.message });
    }
};

// MongoDB operators that execute server-side JavaScript. Never legitimate in a
// client-supplied filter.
const FORBIDDEN_QUERY_KEYS = new Set(['$where', '$function', '$accumulator']);
const MAX_CLIENT_REGEX_LENGTH = 200;

function findForbiddenKey(value, depth = 0) {
    if (depth > 20 || value === null || typeof value !== 'object') return null;
    for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_QUERY_KEYS.has(k)) return k;
        const nested = findForbiddenKey(v, depth + 1);
        if (nested) return nested;
    }
    return null;
}

/**
 * Rejects client filters that would run JavaScript inside MongoDB ($where,
 * $function, $accumulator) or carry oversized "/regex/" search strings
 * (the filter handlers compile those into RegExp; huge patterns = ReDoS).
 */
module.exports.rejectDangerousFilters = function rejectDangerousFilters(req, res, next) {
    const body = req.body || {};
    const bad = findForbiddenKey(body);
    if (bad) {
        return res.status(400).json({ status: false, message: `Operator ${bad} is not allowed` });
    }
    const filters = body.filters && typeof body.filters === 'object' ? body.filters : {};
    for (const v of Object.values(filters)) {
        if (typeof v === 'string' && v.startsWith('/') && v.length > MAX_CLIENT_REGEX_LENGTH) {
            return res.status(400).json({ status: false, message: 'Search text is too long' });
        }
    }
    return next();
};
