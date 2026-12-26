'use strict';

/**
 * Rate limits for the password step of sign-in (POST /base/sendOTPVerify).
 *
 * The old limiter allowed 5 requests per 15 minutes per IP and then blocked
 * the IP for 20 minutes. Before sign-in there is no token, so everyone behind
 * one office/NAT IP shared those 5 requests and locked each other out.
 *
 * Now:
 *  1. loginIpRateLimiter    - per IP, generous; runs BEFORE the body is
 *                             decrypted so floods can't burn CPU on decryption.
 *  2. loginEmailRateLimiter - per email, tighter; runs AFTER reqDecrypt.
 * Wrong-password guessing is still capped by the per-account lockout
 * (services/loginLockout.js), and OTP emails by the resend limit.
 *
 * Counters are in process memory (one set per server process).
 */
const rateLimit = require('express-rate-limit');

const WINDOW_MS = 15 * 60 * 1000;

function minutesUntilReset(req) {
    const reset = req.rateLimit && req.rateLimit.resetTime;
    if (!reset) return Math.ceil(WINDOW_MS / 60000);
    return Math.max(1, Math.ceil((new Date(reset).getTime() - Date.now()) / 60000));
}

function limitHandler(describe) {
    return (req, res) => {
        const minutes = minutesUntilReset(req);
        const message = `${describe} Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
        res.status(429).json({
            status: false,
            msg: message,
            message,
            retryAfterMinutes: minutes,
            error: 'RATE_LIMIT_EXCEEDED'
        });
    };
}

const loginIpRateLimiter = rateLimit({
    windowMs: WINDOW_MS,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: limitHandler('Too many sign-in attempts from your network.')
});

const loginEmailRateLimiter = rateLimit({
    windowMs: WINDOW_MS,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => 'login-email:' + String((req.body && req.body.email) || '').trim().toLowerCase(),
    handler: limitHandler('Too many sign-in attempts for this account.')
});

module.exports = { loginIpRateLimiter, loginEmailRateLimiter };
