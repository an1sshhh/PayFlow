
const mongoose = require("mongoose");

const payment_ledgerSchema = new mongoose.Schema({
    merchant: { type: String },
    merchant_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    payment_type: { type: String, required: true },
    amount: { type: Number, required: true },
    balance: { type: Number, default: 0 },
    transaction_id: { type: String }, // load money doc id
    status: { type: String },
    message: { type: String }, // Loaded from admin panel
    admin_id: { type: mongoose.Schema.Types.ObjectId },
    note: { type: String },
    pay_id: { type: String }
}, { timestamps: true });


payment_ledgerSchema.pre("save", async function (next) {
    if (this.isNew) {
        const old_balance = await payment_ledger_balance
            .find({ merchant_id: this.merchant_id }, { balance: 1 })
            .sort({ createdAt: -1, _id: -1 })
            .limit(1);
        if (this.payment_type === "CR") {
            this.balance = Number(this.amount) / 100;
        } else {
            this.balance = 0;
        }
        if (old_balance && old_balance.length) {
            const prevBalance = old_balance[0].balance;
            if (this.payment_type === "CR") {
                this.balance = prevBalance + Number(this.amount) / 100;
            } else {
                this.balance = prevBalance - Number(this.amount) / 100;
            }
        }
    }
    next();
});
payment_ledgerSchema.index({ createdAt: -1 });
payment_ledgerSchema.index({ merchant_id: -1 });

const payment_ledger_balance = mongoose.model("payment_ledger", payment_ledgerSchema);
module.exports = payment_ledger_balance;