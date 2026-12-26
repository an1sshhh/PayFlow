'use strict';

/**
 * Failed-password bookkeeping shared by /base/sendOTPVerify and /auth/login.
 *
 * Mirrors login(): every wrong password (or unknown email) is stored in
 * login_attempts; after config.loginMaxAttempts failures the account is locked
 * for config.loginLockTimeMinutes. Unknown emails get the same responses as
 * real ones so the endpoint can't be used to discover accounts.
 */
const useragent = require('user-agent');
const config = require('../config');
const loginAttempts = require('../models/login_attempts');
const Users = require('../models/user_management');

async function recordFailedLogin(req, email, userExists) {
    const max = Number(config.loginMaxAttempts) || 6;
    if (!userExists) {
        // A real account answers "locked" once locked; mirror that so unknown
        // emails can't be told apart after repeated attempts.
        const prior = await loginAttempts.countDocuments({ email, success: false });
        if (prior >= max) {
            return { status: false, msg: "locked", lockTimeMinutes: config.loginLockTimeMinutes };
        }
    }
    const ua = useragent.parse(String((req.headers && req.headers['user-agent']) || ''));
    await loginAttempts({
        email,
        userAgent: ua,
        ipAddress: ua.version,
        success: false
    }).save();

    const failures = await loginAttempts.countDocuments({ email, success: false });
    if (failures > max - 1) {
        if (userExists) {
            const lockoutEnd = new Date(Date.now() + Number(config.loginLockTimeMinutes || 30) * 60 * 1000);
            await Users.updateOne({ email }, { lockoutEnd, locked: true });
        }
        return {
            status: false,
            msg: "Invalid login attempts",
            lockTimeMinutes: config.loginLockTimeMinutes
        };
    }
    return {
        status: false,
        msg: "Wrong password",
        remainingAttempts: max - failures
    };
}

module.exports = { recordFailedLogin };
