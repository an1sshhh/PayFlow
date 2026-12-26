const mongoose = require("mongoose");

const pgpDecryptionLogSchema = new mongoose.Schema({
    merchantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Merchant',
        required: true,
        index: true
    },
    merchantName: {
        type: String,
        default: ''
    },
    executionTime: {
        type: Date,
        default: Date.now,
        index: true
    },
    status: {
        type: String,
        enum: ['success', 'failed', 'partial', 'pending'],
        default: 'pending'
    },
    filesFound: {
        type: Number,
        default: 0
    },
    filesProcessed: {
        type: Number,
        default: 0
    },
    duration: {
        type: Number // milliseconds
    },
    errorMessage: {
        type: String,
        default: ''
    },
    details: {
        type: mongoose.Schema.Types.Mixed
    }
}, { timestamps: true });

module.exports = mongoose.model('PGPDecryptionLog', pgpDecryptionLogSchema, 'pgp_decryption_logs');
