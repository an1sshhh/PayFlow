const UserSession = require("../models/user_session");
const config = require("../config");
const useragent = require('user-agent');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { decrypt } = require('./crypto');

/**
 * Generate a secure, unpredictable session identifier.
 * 32 random bytes (256 bits) hex-encoded — not derived from email/userId or
 * any guessable value.
 */
function generateSessionId() {
    return crypto.randomBytes(32).toString('hex');
}

/**
 * Session Management Service
 * Handles concurrent login sessions with configurable limits
 */
class SessionService {

    /**
     * Create a new session for a user
     * @param {Object} params - Session parameters
     * @param {String} params.userId - User ID
     * @param {String} params.email - User email
     * @param {String} params.sessionToken - Encrypted JWT token
     * @param {String} params.refreshToken - Encrypted refresh token
     * @param {Object} params.req - Express request object
     * @returns {Promise<Object>} Created session
     */
    static async createSession({ userId, email, sessionToken, refreshToken, req }) {
        try {
            const userAgent = useragent.parse(req.headers['user-agent']);
            const ipAddress = req.ip || req.connection.remoteAddress || req.headers['x-forwarded-for'];

            // Calculate expiry date from config (in days)
            const expiryDays = config.sessionExpiryDays || 7; // Default: 7 days (increased from 1)
            const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000);

            // Create session object
            const sessionData = {
                userId,
                email,
                sessionId: generateSessionId(),
                sessionToken,
                refreshToken,
                deviceInfo: {
                    userAgent: userAgent,
                    browser: userAgent.name || 'Unknown',
                    os: userAgent.os || 'Unknown',
                    device: userAgent.device || 'Desktop',
                    ipAddress: ipAddress,
                    // Stable client fingerprint; used to tell same-device
                    // re-logins apart from a different device.
                    deviceId: (req.body && req.body.deviceId) || undefined
                },
                isActive: true,
                lastActivity: new Date(),
                expiresAt
            };

            const session = await UserSession.create(sessionData);

            return session;
        } catch (error) {
            console.error('Error creating session:', error);
            throw error;
        }
    }

    /**
     * Enforce session limit for a user by deactivating oldest sessions
     * This allows new login to succeed while terminating old sessions
     * @param {String} userId - User ID
     * @returns {Promise<Number>} Number of sessions deactivated
     */
    static async enforceSessionLimit(userId) {
        try {
            if (!config.enforceSessionLimit) {
                return 0;
            }

            const maxSessions = config.maxConcurrentSessions || 3;
            const activeSessionCount = await UserSession.getActiveSessionCount(userId);


            if (activeSessionCount >= maxSessions) {
                // Deactivate oldest sessions to make room for new login
                // keepCount should be (maxSessions - 1) to leave space for the new session
                const keepCount = maxSessions - 1;
                const deactivatedCount = await UserSession.deactivateOldestSessions(userId, keepCount);
                return deactivatedCount;
            }

            return 0;
        } catch (error) {
            console.error('Error enforcing session limit:', error);
            throw error;
        }
    }

    /**
     * Count active (non-expired) sessions for a user.
     * @param {String} userId - User ID
     * @returns {Promise<Number>} Active session count
     */
    static async getActiveSessionCount(userId) {
        return UserSession.getActiveSessionCount(userId);
    }

    /**
     * Whether the user has an active session on a device OTHER than deviceId.
     * Same-device re-logins (new tab / incognito) return false and log in
     * silently instead of prompting to switch.
     * @param {String} userId - User ID
     * @param {String} deviceId - Current device fingerprint
     * @returns {Promise<Boolean>}
     */
    static async hasActiveSessionOnOtherDevice(userId, deviceId) {
        try {
            return await UserSession.hasActiveSessionOnOtherDevice(userId, deviceId);
        } catch (error) {
            console.error('Error checking other-device sessions:', error);
            return true; // Fail safe: prompt rather than risk a silent 2nd device.
        }
    }

    /**
     * Return the most recently active session on a device OTHER than deviceId,
     * used to describe the existing session in the switch-device prompt.
     * @param {String} userId - User ID
     * @param {String} deviceId - Current device fingerprint
     * @returns {Promise<Object|null>}
     */
    static async getActiveSessionOnOtherDevice(userId, deviceId) {
        try {
            return await UserSession.getActiveSessionOnOtherDevice(userId, deviceId);
        } catch (error) {
            console.error('Error fetching other-device session:', error);
            return null;
        }
    }

    /**
     * Most recent session on ANOTHER device whose refresh token is still valid.
     * Rows with an expired/undecodable refresh token are marked inactive, so a
     * user logged out by token expiry / idle timeout never sees the switch popup.
     */
    static async getLiveSessionOnOtherDevice(userId, deviceId) {
        try {
            const filter = { userId, isActive: true, expiresAt: { $gt: new Date() } };
            if (deviceId) filter['deviceInfo.deviceId'] = { $nin: [deviceId, null] };

            const sessions = await UserSession.find(filter).sort({ lastActivity: -1 });
            const now = Math.floor(Date.now() / 1000);
            const cutoff = SessionService.idleCutoff();
            // Idle sessions are treated like expired ones: the server would reject them anyway.
            const isLive = (s) => {
                if (!s.lastActivity || s.lastActivity <= cutoff) return false;
                try { return (jwt.decode(decrypt(s.refreshToken))?.exp || 0) > now; } catch (e) { return false; }
            };

            const live = sessions.find(isLive) || null;
            const staleIds = sessions.filter((s) => !isLive(s)).map((s) => s._id);
            if (staleIds.length) {
                await UserSession.updateMany(
                    { _id: { $in: staleIds } },
                    { $set: { isActive: false, revokedAt: new Date(), revokeReason: 'REFRESH_TOKEN_EXPIRED' } }
                );
            }
            return live;
        } catch (error) {
            console.error('Error checking live other-device session:', error);
            return null;
        }
    }

    /**
     * Revoke all active sessions for a user, optionally keeping one.
     * Used by the session-switch flow to log the previous device out.
     * @param {String} userId - User ID
     * @param {String} reason - Audit reason (e.g. 'SESSION_SWITCH')
     * @param {String} [exceptSessionDocId] - Session _id to keep active
     * @returns {Promise<Number>} Number of sessions revoked
     */
    static async revokeActiveSessions(userId, reason, exceptSessionDocId) {
        try {
            return await UserSession.revokeActiveSessions(userId, reason, exceptSessionDocId);
        } catch (error) {
            console.error('Error revoking active sessions:', error);
            throw error;
        }
    }

    /**
     * Validate if a session is active
     * @param {String} sessionToken - Session token to validate
     * @returns {Promise<Boolean>} True if session is active
     */
    static async isSessionActive(sessionToken) {
        try {
            const session = await UserSession.findOne({
                sessionToken,
                isActive: true,
                expiresAt: { $gt: new Date() }
            });

            return !!session;
        } catch (error) {
            console.error('Error validating session:', error);
            return false;
        }
    }

    /**
     * Update session last activity time
     * @param {String} sessionToken - Session token
     * @returns {Promise<Boolean>} True if updated successfully
     */
    static async updateActivity(sessionToken) {
        try {
            const result = await UserSession.updateOne(
                { sessionToken, isActive: true },
                { $set: { lastActivity: new Date() } }
            );

            return result.modifiedCount > 0;
        } catch (error) {
            console.error('Error updating session activity:', error);
            return false;
        }
    }

    /**
     * Validate a session AND refresh its last-activity in a SINGLE DB round trip.
     * Combines isSessionActive + updateActivity so the session-validation
     * middleware (which runs on every authenticated request) makes one query
     * instead of two sequential ones. lastActivity is only touched when the
     * session is genuinely active (matches the stricter, expiry-aware filter).
     * @param {String} sessionToken - Session token to validate/touch
     * @returns {Promise<Boolean>} True if the session was active (and touched)
     */
    static async validateAndTouchSession(sessionToken) {
        try {
            const session = await UserSession.findOneAndUpdate(
                {
                    sessionToken,
                    isActive: true,
                    expiresAt: { $gt: new Date() },
                    lastActivity: { $gt: SessionService.idleCutoff() }
                },
                { $set: { lastActivity: new Date() } }
            );

            if (!session) {
                await SessionService.revokeIfIdle({ sessionToken });
            }
            return !!session;
        } catch (error) {
            console.error('Error validating/touching session:', error);
            return false;
        }
    }

    /**
     * Refresh-token flow: swap in the new access token and refresh last-activity,
     * but only for a session that is still active, unexpired and NOT idle — so a
     * timed-out or logged-out session can't be revived via /auth/refresh-token.
     * @param {String} refreshToken - Encrypted refresh token from the cookie
     * @param {String} newSessionToken - Newly issued encrypted access token
     * @returns {Promise<Boolean>} True if the session was active and updated
     */
    static async refreshActiveSession(refreshToken, newSessionToken) {
        try {
            const session = await UserSession.findOneAndUpdate(
                {
                    refreshToken,
                    isActive: true,
                    expiresAt: { $gt: new Date() },
                    lastActivity: { $gt: SessionService.idleCutoff() }
                },
                { $set: { sessionToken: newSessionToken, lastActivity: new Date() } }
            );

            if (!session) {
                await SessionService.revokeIfIdle({ refreshToken });
            }
            return !!session;
        } catch (error) {
            console.error('Error refreshing session:', error);
            return false;
        }
    }

    /**
     * Rotate a session's tokens on /auth/refresh-token.
     *
     * Returns one of:
     *  { status: 'rotated', session }  — old refresh token swapped for the new pair
     *  { status: 'grace', session }    — old token used again within the grace
     *                                    window (e.g. two tabs refreshing at once):
     *                                    caller re-sends the session's current tokens
     *  { status: 'reused' }            — an already-rotated token used after the
     *                                    grace window: the session is revoked
     *  { status: 'invalid' }           — no live session for this token
     */
    static async rotateSession(oldRefreshToken, newSessionToken, newRefreshToken) {
        const now = new Date();
        const session = await UserSession.findOneAndUpdate(
            {
                refreshToken: oldRefreshToken,
                isActive: true,
                expiresAt: { $gt: now },
                lastActivity: { $gt: SessionService.idleCutoff() }
            },
            {
                $set: {
                    sessionToken: newSessionToken,
                    refreshToken: newRefreshToken,
                    previousRefreshToken: oldRefreshToken,
                    refreshRotatedAt: now,
                    lastActivity: now
                }
            },
            { new: true }
        );
        if (session) return { status: 'rotated', session };

        const rotated = await UserSession.findOne({ previousRefreshToken: oldRefreshToken, isActive: true });
        if (rotated) {
            const withinGrace = rotated.refreshRotatedAt
                && now.getTime() - rotated.refreshRotatedAt.getTime() <= SessionService.REFRESH_GRACE_MS
                && rotated.lastActivity > SessionService.idleCutoff();
            if (withinGrace) return { status: 'grace', session: rotated };

            await UserSession.updateOne(
                { _id: rotated._id, isActive: true },
                { $set: { isActive: false, revokedAt: now, revokeReason: 'REFRESH_TOKEN_REUSE' } }
            );
            return { status: 'reused' };
        }

        await SessionService.revokeIfIdle({ refreshToken: oldRefreshToken });
        return { status: 'invalid' };
    }

    /** Sessions whose last activity is older than this are idle. */
    static idleCutoff() {
        return new Date(Date.now() - config.sessionIdleTimeoutMinutes * 60 * 1000);
    }

    /**
     * Mark a still-active session inactive when it failed validation only because
     * it went idle, so the reason is recorded and the row can't be reused.
     * @param {Object} filter - { sessionToken } or { refreshToken }
     */
    static async revokeIfIdle(filter) {
        try {
            await UserSession.updateOne(
                { ...filter, isActive: true, lastActivity: { $lte: SessionService.idleCutoff() } },
                { $set: { isActive: false, revokedAt: new Date(), revokeReason: 'IDLE_TIMEOUT' } }
            );
        } catch (error) {
            console.error('Error revoking idle session:', error);
        }
    }

    /**
     * Deactivate a specific session
     * @param {String} sessionToken - Session token to deactivate
     * @returns {Promise<Boolean>} True if deactivated successfully
     */
    static async deactivateSession(sessionToken, reason = 'LOGOUT') {
        try {
            const result = await UserSession.updateOne(
                { sessionToken },
                { $set: { isActive: false, revokedAt: new Date(), revokeReason: reason } }
            );

            return result.modifiedCount > 0;
        } catch (error) {
            console.error('Error deactivating session:', error);
            return false;
        }
    }

    /**
     * Deactivate all sessions for a user
     * @param {String} userId - User ID
     * @returns {Promise<Number>} Number of sessions deactivated
     */
    static async deactivateAllUserSessions(userId, reason = 'PASSWORD_RESET') {
        try {
            const result = await UserSession.updateMany(
                { userId, isActive: true },
                { $set: { isActive: false, revokedAt: new Date(), revokeReason: reason } }
            );

            return result.modifiedCount;
        } catch (error) {
            console.error('Error deactivating user sessions:', error);
            return false;
        }
    }

    /**
     * Get active sessions for a user
     * @param {String} userId - User ID
     * @returns {Promise<Array>} List of active sessions
     */
    static async getActiveSessions(userId) {
        try {
            const sessions = await UserSession.getActiveSessions(userId);

            // Return sanitized session info
            return sessions.map(session => ({
                sessionId: session._id,
                browser: session.deviceInfo.browser,
                os: session.deviceInfo.os,
                device: session.deviceInfo.device,
                ipAddress: session.deviceInfo.ipAddress,
                lastActivity: session.lastActivity,
                createdAt: session.createdAt
            }));
        } catch (error) {
            console.error('Error getting active sessions:', error);
            throw error;
        }
    }

    /**
     * Cleanup expired and inactive sessions for a user
     * @param {String} userId - User ID
     * @returns {Promise<Number>} Number of sessions cleaned up
     */
    static async cleanupUserSessions(userId) {
        try {
            const deletedCount = await UserSession.cleanupSessions(userId);

         

            return deletedCount;
        } catch (error) {
            console.error('Error cleaning up sessions:', error);
            throw error;
        }
    }

    /**
     * Get session statistics for a user
     * @param {String} userId - User ID
     * @returns {Promise<Object>} Session statistics
     */
    static async getSessionStats(userId) {
        try {
            const activeCount = await UserSession.getActiveSessionCount(userId);
            const totalCount = await UserSession.countDocuments({ userId });
            const maxAllowed = config.maxConcurrentSessions || 3;

            return {
                activeSessions: activeCount,
                totalSessions: totalCount,
                maxAllowed: maxAllowed,
                limitReached: activeCount >= maxAllowed,
                remainingSlots: Math.max(0, maxAllowed - activeCount)
            };
        } catch (error) {
            console.error('Error getting session stats:', error);
            throw error;
        }
    }
}

// How long an already-rotated refresh token is still accepted (concurrent tabs).
SessionService.REFRESH_GRACE_MS = 30 * 1000;

module.exports = SessionService;
