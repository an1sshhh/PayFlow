'use strict';

/**
 * Password security email.
 *
 *  - ADMIN_PASSWORD_CHANGED — an admin user's password was changed, either
 *        through a forgot-password link or from their profile while signed
 *        in. Tells them when, how and from which device, so an unexpected
 *        change can be acted on. Same design and placeholder names as the
 *        merchant panel's PASSWORD_CHANGED; a separate code because both
 *        panels share one email_templates collection.
 *
 * Best-effort: a failure is logged and never undoes or blocks the change.
 */

const axios = require('axios');
const config = require('../config');
const { describeDevice, escapeHtml } = require('./loginAlerts');

const METHODS = {
    reset: 'Reset with an emailed reset link',
    change: 'Changed from your profile'
};

/**
 * @param {{ email: string, name?: string, first_name?: string }} user
 * @param {object} req     the request that changed the password
 * @param {'reset'|'change'} method
 * Returns { sent } — never throws.
 */
async function sendPasswordChangedAlert(user, req, method) {
    try {
        if (!user || !user.email) return { sent: false };
        const info = describeDevice(req);

        const firstName = (user.name && String(user.name).trim().split(/\s+/)[0])
            || (user.first_name && String(user.first_name).trim())
            || String(user.email).split('@')[0];
        const changedAt = new Date().toLocaleString('en-GB', {
            day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata'
        }) + ' IST';

        // Values are HTML-escaped: the user-agent and IP come from the client.
        const data = {
            firstName: escapeHtml(firstName),
            email: escapeHtml(user.email),
            changedAt: escapeHtml(changedAt),
            method: escapeHtml(METHODS[method] || METHODS.change),
            browser: escapeHtml(info.browser),
            os: escapeHtml(info.os),
            device: escapeHtml(info.device),
            ipAddress: escapeHtml(info.ipAddress),
            resetLink: escapeHtml(`${config.location || ''}/auth/forgot-password`),
            APPLICATION_NAME: 'PayFlow Admin'
        };

        await axios.post(config.email_location + '/api/sendmail',
            { tempcode: 'ADMIN_PASSWORD_CHANGED', email_to: user.email, data },
            { headers: { 'Content-Type': 'application/json' }, timeout: 10000 });
        return { sent: true };
    } catch (err) {
        console.error('sendPasswordChangedAlert failed:', err.message);
        return { sent: false };
    }
}

module.exports = { sendPasswordChangedAlert };
