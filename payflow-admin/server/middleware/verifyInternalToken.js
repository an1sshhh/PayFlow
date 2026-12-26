const crypto = require('crypto');
const config = require('../config.js');

// Constant-time comparison to avoid leaking the secret via timing.
const safeEqual = (a, b) => {
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) {
        crypto.timingSafeEqual(bufA, bufA);
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
};

// Guards internal service-to-service routes (e.g. calls from email_service)
// that do not carry a user JWT/cookie. Callers must send the shared secret in
// the `x-internal-token` header. Fails closed if INTERNAL_API_TOKEN is unset.
const verifyInternalToken = (req, res, next) => {
    const configured = config.internal_api_token;
    if (!configured) {
        return res.status(503).json({ status: false, message: 'Internal API is not configured' });
    }

    const provided = req.headers['x-internal-token'];
    if (!provided || !safeEqual(provided, configured)) {
        return res.status(401).json({ status: false, message: 'Unauthorized' });
    }

    return next();
};

module.exports = verifyInternalToken;
