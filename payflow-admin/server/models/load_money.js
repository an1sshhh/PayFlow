const mongoose = require("mongoose");

const { adminLogsPlugin } = require("../middleware/audit");


const load_moneySchema = new mongoose.Schema({
    admin_id: mongoose.Schema.Types.ObjectId,
    merchant: { type: String },
    merchant_id: { type: String },
    // Legacy field names (kept for backward compatibility)
    payment_mode: { type: String },
    recharge_amount: { type: Number },
    bank_ref_no: { type: String },
    bank_txn_date: { type: String },
    note: { type: String },

    // New field names used by the current frontend
    paymentMode: { type: String },
    frequency: { type: String, default: 'NONE' },
    amount: { type: Number },       // stored in cents
    count: { type: Number },
    maxAmount: { type: Number },    // daily/weekly max amount in cents
    maxTxnCount: { type: Number }, // daily/weekly max transaction count
    currency: { type: String, default: 'INR' },
    startDate: { type: Date },
    endDate: { type: Date },
    notes: { type: String },
    weekStartDay: { type: String },
    status: { type: String, default: 'ACTIVE' },
    amountUsed: { type: Number, default: 0 },
    txnCountUsed: { type: Number, default: 0 },
    createdBy: { type: String },
    updatedBy: { type: String }
}, { timestamps: true });

load_moneySchema.plugin(adminLogsPlugin);


module.exports = mongoose.model("load_money", load_moneySchema);
