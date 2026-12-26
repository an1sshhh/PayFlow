const mongoose = require('mongoose');

const funnelEmailLogSchema = new mongoose.Schema(
    {
        funnel_config_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FunnelReportConfig',
            required: true
        },
        merchant_name: { type: String },
        from_date:     { type: String },
        to_date:       { type: String },
        recipient_emails: [{ type: String }],
        status:        { type: String, enum: ['success', 'failed'], required: true },
        attempt:       { type: Number, default: 1 },
        error_message: { type: String },
        attachment_name: { type: String },
        sent_at:       { type: Date, default: Date.now }
    },
    { timestamps: true }
);

module.exports = mongoose.model('FunnelEmailLog', funnelEmailLogSchema);
