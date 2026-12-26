'use strict';

/**
 * One-time "OTP passed" login tickets.
 *
 * Flow: /base/sendOTPVerify (password ok, OTP emailed) → /base/checkotp (OTP ok,
 * returns `otpTicket`) → /auth/login (password + otpTicket → session cookies).
 *
 * Without this, /auth/login created a session from email + password alone, so
 * the OTP step was only enforced in the browser. Only the SHA-256 of the ticket
 * is stored, it expires after LOGIN_TICKET_TTL_MS and can be consumed once.
 */
const crypto = require('crypto');
const OtpStore = require('../models/otp_store');

const LOGIN_TICKET_TTL_MS = 5 * 60 * 1000;
const TICKET_RE = /^[a-f0-9]{64}$/;

function hashLoginTicket(ticket) {
    return crypto.createHash('sha256').update(String(ticket)).digest('hex');
}

function isWellFormed(email, ticket) {
    return typeof email === 'string' && email.length > 0
        && typeof ticket === 'string' && TICKET_RE.test(ticket);
}

/** Mint a ticket for `email`, store its hash and burn the OTP so it can't be replayed. */
async function issueLoginTicket(email) {
    const ticket = crypto.randomBytes(32).toString('hex');
    await OtpStore.updateOne(
        { email },
        {
            $set: {
                loginTicketHash: hashLoginTicket(ticket),
                loginTicketExpiresAt: new Date(Date.now() + LOGIN_TICKET_TTL_MS),
                otpFailedCount: 0
            },
            $unset: { otp: 1, otpHash: 1, otpFailedFor: 1 }
        },
        { upsert: true }
    );
    return ticket;
}

/** True when the ticket is valid. Does not use it up. */
async function isLoginTicketValid(email, ticket) {
    if (!isWellFormed(email, ticket)) return false;
    const found = await OtpStore.exists({
        email,
        loginTicketHash: hashLoginTicket(ticket),
        loginTicketExpiresAt: { $gt: new Date() }
    });
    return !!found;
}

/** Atomically check and use up the ticket. True only for the first caller. */
async function consumeLoginTicket(email, ticket) {
    if (!isWellFormed(email, ticket)) return false;
    const claimed = await OtpStore.findOneAndUpdate(
        {
            email,
            loginTicketHash: hashLoginTicket(ticket),
            loginTicketExpiresAt: { $gt: new Date() }
        },
        { $unset: { loginTicketHash: 1, loginTicketExpiresAt: 1 } }
    );
    return !!claimed;
}

module.exports = { issueLoginTicket, isLoginTicketValid, consumeLoginTicket, LOGIN_TICKET_TTL_MS };
