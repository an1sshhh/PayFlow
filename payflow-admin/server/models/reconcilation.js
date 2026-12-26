const mongoose = require("mongoose");

const reconSchema = new mongoose.Schema({
    from_date: { type: Date, required: true },
    to_date: { type: Date, required: true },
    recon_type: { type: String, required: true },
    fileName: { type: String },
    recon_name: { type: String },
    matchdata: [{
        trans_id: { type: String, required: true },
        merchant_order_token: { type: String },
        curr_code: { type: String },
        amount: { type: Number },
        msg: { type: String, default: "matched" },
        flag_status: { type: String, default: "matched" }
    }],
    unmatchdata: [{
        trans_id: { type: String, required: true },
        merchant_order_token: { type: String },
        curr_code: { type: String },
        amount: { type: Number },
        msg: { type: String, default: "transaction mismatched" },
        flag_status: { type: String, default: "mismatched" }
    }],
    status: { type: String, enum: ["Accepted", "InProgress", "Completed"], default: "InProgress" }
}, { timestamps: true });

reconSchema.index({ createdAt: 1 }, { expireAfterSeconds: 36000000 });

module.exports = mongoose.model("reconcilation", reconSchema, "reconcilation");