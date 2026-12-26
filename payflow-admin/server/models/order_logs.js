const mongoose = require("mongoose");

const orderLogsSchema = new mongoose.Schema({
    orderid: { type: String, required: true },
    title: { type: String, required: true },
    rawdata: { type: Object }
}, { timestamps: true });

orderLogsSchema.index({ createdAt: -1 });

module.exports = mongoose.model("order_logs", orderLogsSchema);