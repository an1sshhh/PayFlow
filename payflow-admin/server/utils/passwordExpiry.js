'use strict';

/**
 * Password expiry policy (PCI DSS 8.3.9 style periodic change).
 *
 *  - A password expires config.password_expiry_days after it is set
 *    (default 15), for every role.
 *  - Users are warned in the app config.password_expiry_warning_days
 *    before that (default 5).
 */
const config = require('../config');

const DAY_MS = 24 * 60 * 60 * 1000;

function expiryDays() {
    return Number(config.password_expiry_days) || 15;
}

function warningDays() {
    return Number(config.password_expiry_warning_days) || 5;
}

/** Expiry for a password set right now. Always computed at call time. */
function newPasswordExpiry(now = new Date()) {
    return new Date(now.getTime() + expiryDays() * DAY_MS);
}

/**
 * True when a stored expiry should be replaced by a fresh one at login:
 * missing, invalid, or further out than the policy allows (e.g. the old
 * "2050-01-01" admin exemption or the old 90-day dates).
 */
function needsExpiryReset(expiresAt, now = new Date()) {
    if (!expiresAt) return true;
    const t = new Date(expiresAt).getTime();
    if (isNaN(t)) return true;
    return t > newPasswordExpiry(now).getTime();
}

function isExpired(expiresAt, now = new Date()) {
    if (!expiresAt) return false;
    const t = new Date(expiresAt).getTime();
    return !isNaN(t) && now.getTime() > t;
}

/** { expiresAt, daysLeft, warn, expired } for the UI. daysLeft rounds up. */
function passwordStatus(expiresAt, now = new Date()) {
    if (!expiresAt || isNaN(new Date(expiresAt).getTime())) {
        return { expiresAt: null, daysLeft: null, warn: false, expired: false };
    }
    const ms = new Date(expiresAt).getTime() - now.getTime();
    const daysLeft = Math.max(0, Math.ceil(ms / DAY_MS));
    return {
        expiresAt: new Date(expiresAt).toISOString(),
        daysLeft,
        warn: ms > 0 && daysLeft <= warningDays(),
        expired: ms <= 0
    };
}

module.exports = { newPasswordExpiry, needsExpiryReset, isExpired, passwordStatus, expiryDays, warningDays };
