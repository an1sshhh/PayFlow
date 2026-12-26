const mongoose = require("mongoose");

const { adminLogsPlugin } = require("../middleware/audit");

const self_ledgerSchema = new mongoose.Schema({
    admin_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    username: { type: String },
    email: { type: String },
    recharge_amount: { type: Number, required: true },
    recharge_count: { type: Number },
    balanceAmount: { type: Number, default: 0 },
    payment_type: { type: String, required: true },
    bank_txn_date: { type: String },
    merchant: { type: String },
    merchant_id: { type: mongoose.Schema.Types.ObjectId },
    redeem_amount: { type: Number },
    note: { type: String }
}, { timestamps: true });

self_ledgerSchema.pre("save", async function (next) {
    if (this.isNew) {
        const old_balance = await mongoose.model("self_ledger").find({}, { balanceAmount: 1 }).sort({ _id: -1 }).limit(1);
        if (this.payment_type === "CR") {
            this.balanceAmount = this.recharge_amount;
        }
        if (old_balance && old_balance.length) {
            const prev_balance = Number(old_balance[0].balanceAmount) || 0;
            if (this.payment_type === "CR") {
                this.balanceAmount = this.recharge_amount + prev_balance;
            } else if (this.payment_type === "DR" && this.redeem_amount) {
                this.balanceAmount = prev_balance - this.redeem_amount;
            }
        }
    }
    next();
});

self_ledgerSchema.index({ createdAt: -1 });
self_ledgerSchema.index({ admin_id: -1 });

self_ledgerSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("self_ledger", self_ledgerSchema);
