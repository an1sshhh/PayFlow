const mongoose = require("mongoose");

const userSessionSchema = new mongoose.Schema({
    userId: { 
        type: mongoose.Schema.Types.ObjectId, 
        ref: 'users',
        required: true,
        index: true
    },
    email: { 
        type: String, 
        required: true,
        index: true
    },
    sessionId: {
        type: String,
        unique: true,
        sparse: true,
        index: true
    },
    sessionToken: { 
        type: String, 
        required: true,
        unique: true,
        index: true
    },
    refreshToken: {
        type: String,
        required: true
    },
    deviceInfo: {
        userAgent: { type: Object },
        browser: { type: String },
        os: { type: String },
        device: { type: String },
        ipAddress: { type: String },
        deviceId: { type: String, index: true, sparse: true }
    },
    isActive: { 
        type: Boolean, 
        default: true,
        index: true
    },
    lastActivity: { 
        type: Date, 
        default: Date.now,
        index: true
    },
    expiresAt: { 
        type: Date,
        required: true
    },
    // Audit trail for why/when a session stopped being active.
    revokedAt: {
        type: Date
    },
    revokeReason: {
        type: String
    },
    // Refresh-token rotation: the token replaced at the last refresh, kept
    // briefly so concurrent tabs aren't logged out and so later reuse of an
    // old token can be detected (and the session revoked).
    previousRefreshToken: {
        type: String,
        index: true,
        sparse: true
    },
    refreshRotatedAt: {
        type: Date
    }
}, { 
    timestamps: true 
});

// Compound index for efficient queries
userSessionSchema.index({ userId: 1, isActive: 1, lastActivity: -1 });

// TTL index to automatically remove expired sessions
userSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Method to mark session as inactive
userSessionSchema.methods.deactivate = function() {
    this.isActive = false;
    return this.save();
};

// Static method to get active session count for a user
userSessionSchema.statics.getActiveSessionCount = async function(userId) {
    return this.countDocuments({ 
        userId: userId, 
        isActive: true,
        expiresAt: { $gt: new Date() }
    });
};

// Static method to get active sessions for a user
userSessionSchema.statics.getActiveSessions = async function(userId) {
    return this.find({ 
        userId: userId, 
        isActive: true,
        expiresAt: { $gt: new Date() }
    }).sort({ lastActivity: -1 });
};

// Static method to deactivate oldest sessions
userSessionSchema.statics.deactivateOldestSessions = async function(userId, keepCount, reason = 'SESSION_LIMIT') {
    // Get all active sessions sorted by lastActivity (oldest first)
    const sessions = await this.find({ 
        userId: userId, 
        isActive: true,
        expiresAt: { $gt: new Date() }
    }).sort({ lastActivity: 1 });

    // Calculate how many sessions need to be deactivated
    const sessionsToDeactivateCount = sessions.length - keepCount;
    
    if (sessionsToDeactivateCount > 0) {
        // Deactivate the oldest sessions
        const sessionsToDeactivate = sessions.slice(0, sessionsToDeactivateCount);
        const sessionIds = sessionsToDeactivate.map(s => s._id);
        
        await this.updateMany(
            { _id: { $in: sessionIds } },
            { $set: { isActive: false, revokedAt: new Date(), revokeReason: reason } }
        );
        
        return sessionIds.length;
    }
    
    return 0;
};

userSessionSchema.statics.hasActiveSessionOnOtherDevice = async function(userId, deviceId) {
    const count = await this.countDocuments({
        userId,
        isActive: true,
        expiresAt: { $gt: new Date() },
        'deviceInfo.deviceId': { $nin: [deviceId, null] }
    });
    return count > 0;
};

userSessionSchema.statics.getActiveSessionOnOtherDevice = async function(userId, deviceId) {
    return this.findOne({
        userId,
        isActive: true,
        expiresAt: { $gt: new Date() },
        'deviceInfo.deviceId': { $nin: [deviceId, null] }
    }).sort({ lastActivity: -1 });
};

userSessionSchema.statics.revokeActiveSessions = async function(userId, reason, exceptSessionDocId) {
    const query = {
        userId: userId,
        isActive: true
    };
    if (exceptSessionDocId) {
        query._id = { $ne: exceptSessionDocId };
    }
    const result = await this.updateMany(
        query,
        { $set: { isActive: false, revokedAt: new Date(), revokeReason: reason || 'SESSION_REVOKED' } }
    );
    return result.modifiedCount || 0;
};

// Static method to cleanup inactive or expired sessions
userSessionSchema.statics.cleanupSessions = async function(userId) {
    const result = await this.deleteMany({
        $or: [
            { userId: userId, isActive: false },
            { userId: userId, expiresAt: { $lt: new Date() } }
        ]
    });
    return result.deletedCount;
};

module.exports = mongoose.model("user_sessions", userSessionSchema);
