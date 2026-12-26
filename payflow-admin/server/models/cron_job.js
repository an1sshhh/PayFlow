const mongoose = require("mongoose");

const cronJobSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        index: true
    },
    job_date: {
        type: Date,
        required: true,
        index: true
    },
    status: {
        type: String,
        enum: ['pending', 'in_progress', 'completed', 'failed'],
        default: 'pending'
    },
    started_at: {
        type: Date,
        default: Date.now
    },
    completed_at: {
        type: Date
    },
    error_message: {
        type: String
    },
    metadata: {
        type: Object
    }
}, {
    timestamps: true
});

// Index for efficient querying
cronJobSchema.index({ job_date: -1, status: 1 });

module.exports = mongoose.model('CronJob', cronJobSchema);
