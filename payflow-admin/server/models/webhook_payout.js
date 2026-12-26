const mongoose = require("mongoose");

const webhookPayoutExSchema = new mongoose.Schema(
  {
    orders: { type: Number, required: true },
    status: { type: String, default: "pending" },
  },
  { timestamps: true }
);

webhookPayoutExSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });

module.exports = mongoose.model("webhooks_payout_ex", webhookPayoutExSchema);