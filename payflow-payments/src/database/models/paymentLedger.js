const mongoose = require('mongoose');

const payment_ledgerSchema = new mongoose.Schema(
	{
		merchant_id: {
			type: mongoose.Schema.Types.ObjectId,
			ref: "merchants",
			required: true,
			index: true
		},
		merchant_name: { type: String },
		trans_id: { type: String, unique: true },
		paymentMode: {
			type: String,
			enum: ["IMPS", "NEFT", "RTGS", "UPI"],
			required: true,
			index: true
		},

		frequency: {
			type: String,
			enum: ["NONE", "DAILY", "WEEKLY", "CUSTOM"],
			required: true,
			index: true
		},
		// window boundaries for aggregation (per-day or per-week)
		// Not required for NONE frequency (lifetime limit)
		windowStart: {
			type: Date,
			required: function () {
				return this.frequency !== "NONE";
			},
			index: true
		},
		windowEnd: {
			type: Date,
			required: function () {
				return this.frequency !== "NONE";
			}
		},
		amountUsed: {
			type: Number,
			default: 0
		},
		txnCountUsed: {
			type: Number,
			default: 0
		},
		balanceAmount: {
			type: Number,
			default: 0
		},
		balanceCount: {
			type: Number,
			default: 0
		},
		count: {
			type: Number,
			default: 1
		},
		amount: {
			type: Number,
			default: 0
		},
		lastTxnAt: {
			type: Date
		},
		meta: {
			type: Object
		}
	},
	{ timestamps: true }
);



payment_ledgerSchema.index(
	{
		merchant_id: 1,
		paymentMode: 1,
		frequency: 1,
		trans_id: 1
	}
);


const payment_ledger_balance = mongoose.model('payment_ledger', payment_ledgerSchema);
module.exports = payment_ledger_balance;
module.exports.payment_ledgerSchema = payment_ledgerSchema;
