const crypto = require('crypto');
const mongoose = require("mongoose");
const keystore = require("../services/keystore");
const config = require("../config.js");
const { adminLogsPlugin } = require("../middleware/audit");

const restrictCardSchema = new mongoose.Schema({
    value: { type: String, required: true, unique: true },
    expiry: { type: Number }
}, { timestamps: true });

restrictCardSchema.plugin(adminLogsPlugin);

restrictCardSchema.pre('save', function (next) {
    try {
        const encryptionKey = keystore.decrypt(config.encrypt_password);
        this.value = keystore.encryptCreditCardNumber(this.value, encryptionKey);
        next();
    } catch (error) {
        console.error('Error encrypting credit card value during save:', error);
        next(error);
    }
});

restrictCardSchema.pre('findOneAndUpdate', function (next) {
    if (this._update && this._update.value) {
        try {
            const encryptionKey = keystore.decrypt(config.encrypt_password);
            this._update.value = keystore.encryptCreditCardNumber(this._update.value, encryptionKey);
        } catch (error) {
            console.error('Error encrypting credit card value during update:', error);
            return next(error);
        }
    }
    next();
});

module.exports = mongoose.model("restrictcard", restrictCardSchema);