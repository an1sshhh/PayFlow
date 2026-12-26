const mongoose = require('mongoose');

/**
 * Devices a user has completed a full sign-in (password + OTP) from.
 * Used to tell "login initiated" apart from "new device trying to sign in".
 * deviceKey is a SHA-256 (see services/loginAlerts.js), never the raw device id.
 */
const knownDeviceSchema = new mongoose.Schema({
    email: { type: String, required: true },
    deviceKey: { type: String, required: true },
    browser: { type: String },
    os: { type: String },
    device: { type: String },
    lastIp: { type: String },
    lastSeenAt: { type: Date }
}, { timestamps: true });

knownDeviceSchema.index({ email: 1, deviceKey: 1 }, { unique: true });

module.exports = mongoose.model('known_device', knownDeviceSchema);
