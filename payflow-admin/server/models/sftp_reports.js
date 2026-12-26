const mongoose = require("mongoose");

const sftpReportsSchema = new mongoose.Schema({
    fileName: {
        type: String,
        required: true
    },
    filter: {
        type: String,
        required: true
    },
    recordCount: {
        type: Number,
        default: 0
    },
    fileSize: {
        type: Number,
        default: 0
    },
    dateRange: {
        from: Date,
        to: Date
    },
    errorMessage: String
}, { 
    timestamps: true 
});

// Add indexes for better query performance
sftpReportsSchema.index({ createdAt: -1 });
sftpReportsSchema.index({ status: 1 });
sftpReportsSchema.index({ fileName: 1 });

// TTL index - reports will be automatically deleted after 30 days (2592000 seconds)
sftpReportsSchema.index({ createdAt: 1 }, { expireAfterSeconds: 2592000 });

module.exports = mongoose.model("sftp_reports", sftpReportsSchema, "sftp_reports");
