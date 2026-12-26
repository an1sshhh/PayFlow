const crypto = require('crypto');

/**
 * Only the PayFlow API server may call this service. It sends the shared secret
 * INTERNAL_API_TOKEN in the `x-internal-token` header.
 *
 * Without this, anyone who can reach the port could send genuine PayFlow emails
 * (any template, recipient and link) or overwrite a user's OTP.
 *
 * Rollout: enforced once INTERNAL_API_TOKEN is set. While it is unset the
 * service still works but logs a warning, so deploying this doesn't stop
 * login/OTP emails before the variable is configured.
 */
const safeEqual = (a, b) => {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
};

let warned = false;

module.exports = function requireInternalToken(req, res, next) {
    const configured = process.env.INTERNAL_API_TOKEN;
    if (!configured) {
        if (!warned) {
            warned = true;
            process.stderr.write('[email_service] WARNING: INTERNAL_API_TOKEN is not set - /api is callable by anyone who can reach this port. Set it here and in server/.env.\n');
        }
        return next();
    }
    const provided = req.headers['x-internal-token'];
    if (!provided || !safeEqual(provided, configured)) {
        return res.status(401).json({ status: false, message: 'Unauthorized' });
    }
    return next();
};
