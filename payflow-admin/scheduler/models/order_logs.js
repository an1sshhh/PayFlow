const mongoose = require("mongoose");

const orderLogsSchema = new mongoose.Schema({
    orderid: { type: String},
    title: { type: String},
    rawdata: { type: Object },
},{ timestamps: true });

orderLogsSchema.index({createdAt: -1});
orderLogsSchema.index({createdAt: 1},{expireAfterSeconds: 1296000});
module.exports = mongoose.model("order_logs", orderLogsSchema);