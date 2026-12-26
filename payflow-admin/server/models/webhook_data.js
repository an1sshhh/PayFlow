const mongoose = require("mongoose");

const webhookSchema = new mongoose.Schema({
    order_id: { type: String, required: true },
    data: { type: Object, default: {} },
    prev_status: { type: Object, default: {} },
    webhook_resp: { type: Object, default: {} },
    webhook_id: { type: String, required: true },
    status: { type: Boolean, default: false }
}, {
    timestamps: true
});
webhookSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7200 });
module.exports = mongoose.model("webhook_calls", webhookSchema);