const mongoose = require("mongoose");

/**
 * Creates a reusable email log schema with configurable schedule type
 * @param {string} scheduleType - The type of schedule (daily, weekly, monthly)
 * @returns {mongoose.Schema} - Configured email log schema
 */
function createEmailLogSchema(scheduleType) {
    return new mongoose.Schema({
        emailSchedulerConfig: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "EmailSchedulerConfig",
            required: true
        },
        scheduleType: { type: String, default: scheduleType },
        emailIds: { type: [String], required: true },
        subject: { type: String },
        status: { type: String, enum: ["success", "failed"], required: true },
        is_multiple: { type: Boolean, default: false },
        name: { type: String },
        attachments: [
            {
                filename: { type: String },
                path: { type: String }
            }
        ],
        errorMessage: { type: String, default: null },
        sentAt: { type: Date, default: Date.now }
    }, { timestamps: true });
}

module.exports = createEmailLogSchema;
