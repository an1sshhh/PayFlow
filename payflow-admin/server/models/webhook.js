const mongoose = require("mongoose");

const webhookexSchema = new mongoose.Schema({
    orders: { type: Number, required: true },
    status: { type: String, default: "pending" }
}, {
    timestamps: true
});
webhookexSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7200 });
module.exports = mongoose.model("webhooks_ex", webhookexSchema);

