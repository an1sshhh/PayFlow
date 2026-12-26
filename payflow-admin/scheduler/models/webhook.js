const mongoose = require("mongoose");

const webhookexSchema = new mongoose.Schema({
    orders: Number,
    status:String
}, {
    timestamps: true
});
webhookexSchema.index({createdAt: 1},{expireAfterSeconds: 86400});
module.exports = mongoose.model("webhooks_ex", webhookexSchema);