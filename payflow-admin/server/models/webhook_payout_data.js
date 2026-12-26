const mongoose = require("mongoose");

const webhookPayoutSchema = new mongoose.Schema(
  {
    order_id: { type: String, required: true },
    data: { type: Object, default: {} },
    prev_status: { type: Object, default: {} },
    webhook_resp: { type: Object, default: {} },
    webhook_id: { type: String, required: true },
    status: { type: Boolean, default: false },
  },
  { timestamps: true }
);

webhookPayoutSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });

module.exports = mongoose.model("webhook_payout_calls", webhookPayoutSchema);