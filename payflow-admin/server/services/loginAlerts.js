'use strict';

/**
 * Sign-in security emails.
 *
 *  - LOGIN_INITIATED   — password accepted on a device the user has signed in
 *                        from before; the OTP step is next.
 *  - NEW_DEVICE_LOGIN  — password accepted on a device with no previous
 *                        completed sign-in for this user ("a new device is
 *                        trying to sign in").
 *
 * A device becomes "known" only after a full sign-in (password + OTP), via
 * rememberDevice() in /auth/login. Alerts are best-effort: a failure is logged
 * and never blocks sign-in.
 */

const crypto = require('crypto');
const axios = require('axios');
const useragent = require('user-agent');
const config = require('../config');
const KnownDevice = require('../models/known_device');

const DEVICE_ID_RE = /^dev_[A-Za-z0-9_-]{6,100}$/;

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const clean = (v) => (v && v !== 'Other' && String(v).trim() !== '') ? String(v).slice(0, 100) : 'Unknown';

function clientIp(req) {
    const forwarded = req.headers?.['x-forwarded-for'];
    const ip = (forwarded ? String(forwarded).split(',')[0].trim() : '')
        || req.ip
        || req.connection?.remoteAddress
        || 'Unknown';
    return ip.replace(/^::ffff:/i, '').slice(0, 64);
}

/** Browser / OS / device / IP of the request, for the alert and the device record. */
function describeDevice(req) {
    const ua = useragent.parse(String(req.headers?.['user-agent'] || ''));
    const browser = clean(ua?.name);
    const os = clean(ua?.os);
    const family = clean(ua?.device);
    const device = family !== 'Unknown' ? family : (os !== 'Unknown' ? `${os} PC` : 'Unknown');
    return { browser, os, device, ipAddress: clientIp(req) };
}

/**
 * Stable per-device key. Uses the browser's persistent device id (sent by the
 * Angular app) when present, otherwise browser+OS+device. Stored hashed.
 */
function deviceKey(deviceId, info) {
    const basis = (typeof deviceId === 'string' && DEVICE_ID_RE.test(deviceId))
        ? `id:${deviceId}`
        : `ua:${info.browser}|${info.os}|${info.device}`;
    return crypto.createHash('sha256').update(basis).digest('hex');
}

async function isKnownDevice(email, key) {
    return !!(await KnownDevice.exists({ email: String(email).toLowerCase(), deviceKey: key }));
}

/** Call after a completed sign-in (password + OTP). */
async function rememberDevice(email, req, deviceId) {
    try {
        const info = describeDevice(req);
        const key = deviceKey(deviceId, info);
        await KnownDevice.updateOne(
            { email: String(email).toLowerCase(), deviceKey: key },
            {
                $set: {
                    browser: info.browser, os: info.os, device: info.device,
                    lastIp: info.ipAddress, lastSeenAt: new Date()
                }
            },
            { upsert: true }
        );
    } catch (err) {
        console.error('rememberDevice failed:', err.message);
    }
}

/**
 * Call when the password has been accepted (sign-in initiated). Sends
 * NEW_DEVICE_LOGIN for an unknown device, otherwise LOGIN_INITIATED.
 * Returns { sent, template } — never throws.
 */
async function sendLoginInitiatedAlert(user, req, deviceId) {
    try {
        if (!user || !user.email) return { sent: false };
        const info = describeDevice(req);
        const known = await isKnownDevice(user.email, deviceKey(deviceId, info));
        const template = known ? 'LOGIN_INITIATED' : 'NEW_DEVICE_LOGIN';

        const firstName = (user.name && String(user.name).trim().split(/\s+/)[0])
            || String(user.email).split('@')[0];
        const loginTime = new Date().toLocaleString('en-GB', {
            day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata'
        }) + ' IST';

        // Values are HTML-escaped: the user-agent and IP come from the client.
        const data = {
            firstName: escapeHtml(firstName),
            email: escapeHtml(user.email),
            loginTime: escapeHtml(loginTime),
            browser: escapeHtml(info.browser),
            os: escapeHtml(info.os),
            device: escapeHtml(info.device),
            ipAddress: escapeHtml(info.ipAddress),
            APPLICATION_NAME: 'PayFlow Admin'
        };

        await axios.post(config.email_location + '/api/sendmail',
            { tempcode: template, email_to: user.email, data },
            { headers: { 'Content-Type': 'application/json' }, timeout: 10000 });
        return { sent: true, template };
    } catch (err) {
        console.error('sendLoginInitiatedAlert failed:', err.message);
        return { sent: false };
    }
}

module.exports = { sendLoginInitiatedAlert, rememberDevice, describeDevice, deviceKey, isKnownDevice, escapeHtml };
