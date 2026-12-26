const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const orderSubSchema = new mongoose.Schema({
    order_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    currency: { type: String, required: true },
    txnid: { type: String, required: true },
    amount: { type: Number, required: true },
    tdr: { type: Number, default: 0 },
    tax: { type: Number, default: 0 },
    settlement_amount: { type: Number, default: 0 }
}, { _id: false });

const settlementSchema = new mongoose.Schema({
    from_date: { type: Date },
    to_date: { type: Date },
    display_from_date: { type: String },
    display_to_date: { type: String },
    order: { type: [orderSubSchema], default: [] },
    refund_order: { type: [orderSubSchema], default: [] },
    cashback_order: { type: [orderSubSchema], default: [] },
    total_amount: { type: Number, default: 0 },
    total_amount1: { type: Object, default: {} },
    total_net_amount: { type: Number, default: 0 },
    settlement_currency: { type: String },
    total_tdr: { type: Number, default: 0 },
    total_tax: { type: Number, default: 0 },
    total_settlement_amount: { type: Number, default: 0 },
    merchant_id: { type: mongoose.Schema.Types.ObjectId, ref: "merchant", required: true },
    status: { type: String, enum: ["Settled", "Unsettled"], default: "Unsettled" },
    utr_id: { type: String },
    bankaccount: { type: String },
    note: { type: String },
    settlement_type: { type: String }
}, { timestamps: true });

settlementSchema.plugin(adminLogsPlugin);

settlementSchema.index({ createdAt: 1 }, { expireAfterSeconds: 36000000 });

module.exports = mongoose.model("settlement", settlementSchema, "settlement");