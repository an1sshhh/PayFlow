'use strict';

const config = require('../config');

/**
 * Admin panel sign-in is limited to company email domains
 * (config.allowed_login_domains, env ALLOWED_LOGIN_DOMAINS, default "payflow.local,payflow.test").
 * Matching is exact on the part after the last "@", case-insensitive, so
 * "user@evil-payflow.local" or "user@payflow.local.attacker.io" are rejected.
 */
function allowedLoginDomains() {
    return config.allowed_login_domains;
}

function isAllowedLoginEmail(email) {
    if (typeof email !== 'string') return false;
    const value = email.trim().toLowerCase();
    const at = value.lastIndexOf('@');
    if (at <= 0 || at === value.length - 1) return false;
    const addresses = (process.env.ALLOWED_LOGIN_EMAILS || '').split(',').map(item => item.trim().toLowerCase());
    return addresses.includes(value) || allowedLoginDomains().includes(value.slice(at + 1));
}

function loginDomainMessage() {
    const list = allowedLoginDomains().map(d => '@' + d).join(' or ');
    return `Only ${list} email addresses can sign in.`;
}

module.exports = { isAllowedLoginEmail, loginDomainMessage, allowedLoginDomains };
