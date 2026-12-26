'use strict';

/**
 * Attach the shared INTERNAL_API_TOKEN to every request this server makes to
 * the email service (config.email_location), so the email service can reject
 * callers that aren't us (see email_service/middleware/internalToken.js).
 * Installed once at startup on the shared axios instance.
 */
const axios = require('axios');
const config = require('../config');

let installed = false;

function installEmailServiceAuth() {
    if (installed) return;
    installed = true;
    axios.interceptors.request.use((cfg) => {
        const base = config.email_location;
        const token = config.internal_api_token;
        if (base && token && typeof cfg.url === 'string' && cfg.url.startsWith(base)) {
            cfg.headers = cfg.headers || {};
            if (typeof cfg.headers.set === 'function') cfg.headers.set('x-internal-token', token);
            else cfg.headers['x-internal-token'] = token;
        }
        return cfg;
    });
}

module.exports = { installEmailServiceAuth };
