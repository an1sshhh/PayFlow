const mongoose = require('mongoose');

const self_ledgerSchema = new mongoose.Schema(
	{
		admin_id: mongoose.Schema.Types.ObjectId,
		username: { type: String },
		email: { type: String },
		recharge_amount: { type: Number, require: true },
		acc_balance: { type: Number, default: 0 },
		payment_type: { type: String },
		bank_txn_date: { type: String },
		merchant: { type: String },
		merchant_id: mongoose.Schema.Types.ObjectId,
		redeem_amount: { type: Number, require: true },
		note: { type: String },
	},
	{ timestamps: true }
);

self_ledgerSchema.pre('save', async function (next) {
	if (this.isNew) {
		const old_balance = await self_ledger_balance
			.find({}, { acc_balance: 1, payment_type: 1 })
			.sort({ _id: -1 })
			.limit(1);

		if (this.payment_type == 'CR') {
			this.acc_balance = this.recharge_amount;
		}

		if (old_balance?.length) {
			if (this.payment_type == 'CR') {
				this.acc_balance = this.recharge_amount + JSON.parse(JSON.stringify(old_balance))[0].acc_balance;
			} else {
				this.acc_balance = Number(JSON.parse(JSON.stringify(old_balance))[0].acc_balance) - Number(this.redeem_amount);
			}
		}
	}
	next();
});

self_ledgerSchema.index({ createdAt: -1 });
self_ledgerSchema.index({ admin_id: -1 });
let self_ledger_balance = mongoose.model('self_ledger', self_ledgerSchema);
module.exports = self_ledger_balance;
