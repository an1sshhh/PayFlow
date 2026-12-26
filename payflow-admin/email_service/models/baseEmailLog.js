const mongoose = require("mongoose");

/**
 * Base schema for email logs (daily, weekly, monthly)
 * @param {String} scheduleTypeDefault - Default value for scheduleType field
 * @returns {mongoose.Schema}
 */
function createEmailLogSchema(scheduleTypeDefault) {
    return new mongoose.Schema({
        emailSchedulerConfig: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "EmailSchedulerConfig",
            required: true
        },
        scheduleType: { type: String, default: scheduleTypeDefault },
        emailIds: { type: [String], required: true },
        subject: { type: String },
        status: { type: String, enum: ["success", "failed"], required: true },
        is_multiple: { type: Boolean, default: false },
        name: { type: String },
        attachments: [
            {
                filename: String,
                path: String,
            }
        ],
        errorMessage: { type: String, default: null },
        sentAt: { type: Date, default: Date.now }
    }, { timestamps: true });
}

module.exports = { createEmailLogSchema };
