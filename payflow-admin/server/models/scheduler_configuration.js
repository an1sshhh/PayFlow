const mongoose = require("mongoose");

const schedulerSchema = new mongoose.Schema({
    name: { type: String, required: true, unique: true, index: true },
    description: { type: String },
    // Trigger configuration
    trigger_type: { 
        type: String, 
        enum: ['manual', 'interval', 'cron'],
        default: 'interval'
    },
    interval: { type: Number }, // For interval-based triggers (in minutes)
    interval_type: { type: String }, // 'minutes', 'hours', 'days'
    cron_expression: { type: String }, // For cron-based triggers
    // Handler configuration
    handler: {
        type: String,
        enum: ['PGP_DECRYPTION', 'ENBD_REPORT', 'FUNNEL_REPORT', 'REFUND_REPORT', 'TOKEN_REFRESH', 'STATUS_CHECK', 'TXN_NOTIFICATION', 'EOD_REPORT'],
        required: true
    },
    handler_config: { 
        type: mongoose.Schema.Types.Mixed,
        default: {}
    },
    // Retry configuration
    max_retries: { type: Number, default: 3 },
    retry_delay_minutes: { type: Number, default: 5 },
    // Job scheduling
    merchant_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Merchant' },
    priority: { type: Number, default: 0 },
    enabled: { type: Boolean, default: true },
    status: { type: Boolean, default: true },
    last_execution_time: { type: Date },
    last_execution_status: { type: String, enum: ['success', 'failed', 'pending'], default: 'pending' },
    next_scheduled_execution: { type: Date },
    // Statistics
    total_executions: { type: Number, default: 0 },
    successful_executions: { type: Number, default: 0 },
    failed_executions: { type: Number, default: 0 },
    created_by: { type: String },
    updated_by: { type: String }
}, {
    timestamps: true
});

// Index for efficient querying
schedulerSchema.index({ handler: 1, enabled: 1 });
schedulerSchema.index({ merchant_id: 1 });
schedulerSchema.index({ last_execution_time: -1 });

module.exports = mongoose.model("scheduler_configuration", schedulerSchema, 'scheduler_configuration');