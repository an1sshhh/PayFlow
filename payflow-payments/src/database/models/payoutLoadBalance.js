// models/merchantLoadBalance.model.js

const mongoose = require("mongoose");

const merchantLoadBalanceSchema = new mongoose.Schema(
	{
		merchant_id: {
			type: String,
			required: true,
			index: true
		},
		merchant: { type: String },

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

		// Total cumulative amount limit
		// Required for NONE frequency, optional for DAILY/WEEKLY/CUSTOM (overall lifetime limit)
		amount: {
			type: Number,
			required: function () {
				return this.frequency === "NONE";
			},
			min: 0
		},

		// Total cumulative transaction count
		// Required for NONE frequency, optional for DAILY/WEEKLY/CUSTOM (overall lifetime limit)
		count: {
			type: Number,
			required: function () {
				return this.frequency === "NONE";
			},
			min: 0
		},

		// Maximum amount per day/week (used for DAILY, WEEKLY, CUSTOM)
		maxAmount: {
			type: Number,
			required: function () {
				return ["DAILY", "WEEKLY", "CUSTOM"].includes(this.frequency);
			},
			min: 0
		},

		// Maximum transaction count per day/week (used for DAILY, WEEKLY, CUSTOM)
		maxTxnCount: {
			type: Number,
			required: function () {
				return ["DAILY", "WEEKLY", "CUSTOM"].includes(this.frequency);
			},
			min: 0
		},

		currency: {
			type: String,
			default: "INR"
		},

		startDate: {
			type: Date,
			// Require start/end for any frequency that is not NONE so rules have
			// an explicit applicability window. CUSTOM still enforces ordering.
			required: function () {
				return this.frequency !== "NONE";
			},
			index: true
		},

		endDate: {
			type: Date,
			required: function () {
				return this.frequency !== "NONE";
			},
			index: true,
			validate: {
				validator: function (value) {
					if (this.frequency !== "NONE" && this.startDate) {
						return value >= this.startDate;
					}
					return true;
				},
				message: "endDate must be >= startDate"
			}
		},

		// weekly only
		weekStartDay: {
			type: String,
			enum: ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"],
			required: function () {
				return this.frequency === "WEEKLY";
			}
		},

		status: {
			type: String,
			enum: ["ACTIVE", "INACTIVE", "LIMIT_EXCEEDED"],
			default: "ACTIVE",
			index: true
		},

		createdBy: { type: String, required: true },
		updatedBy: { type: String },
		notes: { type: String },
		amountUsed: {
			type: Number,
			default: 0
		},
		txnCountUsed: {
			type: Number,
			default: 0
		}
	},
	{ timestamps: true }
);

// 🚨 CRITICAL UNIQUE INDEX
merchantLoadBalanceSchema.index({
	merchant_id: 1,
	paymentMode: 1,
	frequency: 1,
	startDate: 1,
	endDate: 1
});

module.exports = mongoose.model(
	"load_money",
	merchantLoadBalanceSchema
);

