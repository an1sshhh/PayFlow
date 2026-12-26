const mongoose = require('mongoose');

const orderEmailLogSchema = new mongoose.Schema(
    {
        orderId:              { type: mongoose.Schema.Types.ObjectId, ref: 'orders', required: true },
        merchantId:           { type: mongoose.Schema.Types.ObjectId, ref: 'merchant', required: true },
        trans_id:             { type: String },
        merchant_order_token: { type: String },
        status:               { type: String, required: true },
        email_sent:           { type: Boolean, default: false },
        email_sent_at:        { type: Date },
        recipient_email:      { type: String },
        retry_count:          { type: Number, default: 0 },
        error:                { type: String },
    },
    { timestamps: true, collection: 'order_email_logs' }
);

// Idempotency guard — one log entry per order × status pair
orderEmailLogSchema.index({ orderId: 1, status: 1 }, { unique: true });
// Scheduler's main fetch query
orderEmailLogSchema.index({ merchantId: 1, createdAt: -1 });
// Retry queue — find pending/failed sends
orderEmailLogSchema.index({ email_sent: 1, retry_count: 1 });
// Admin lookup by transaction ID
orderEmailLogSchema.index({ trans_id: 1 });

module.exports = mongoose.model('OrderEmailLog', orderEmailLogSchema, 'order_email_logs');
