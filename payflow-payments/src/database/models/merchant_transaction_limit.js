const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const merchantTransactionLimitSchema = new Schema(
	{
		mid: { type: String, required: true },
		merchant_id: { type: Schema.Types.ObjectId, ref: 'merchant', required: true },

		// Velocity Mapping - Limit Type and Thresholds
		velocity_mapping: {
			daily_transaction_limit: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			weekly_transaction_limit: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			monthly_transaction_limit: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			quarterly_transaction_limit: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			half_yearly_transaction_limit: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			yearly_transaction_limit: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
		},

		// Per Transaction Amount Limits by Payment Method
		per_transaction_limits: {
			debit_card: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			credit_card: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			upi: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			wallet: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
			bank_transfer: {
				threshold: { type: Number, default: 0 },
				limit: { type: Number, default: 0 },
			},
		},

		// Timezone used to compute daily/weekly/... period boundaries when
		// aggregating CAPTURED orders. Defaults to Asia/Kolkata when not set.
		timezone: { type: String, default: 'Asia/Kolkata' },

		// Metadata
		is_active: { type: Boolean, default: true },
		created_by: { type: String },
		created_by_name: { type: String },
		updated_by: { type: String },
		updated_by_name: { type: String },
	},
	{
		timestamps: true,
		collection: 'merchant_transaction_limits',
	}
);

// Indexes for query performance
merchantTransactionLimitSchema.index({ mid: 1 }, { unique: true });
merchantTransactionLimitSchema.index({ merchant_id: 1 });
merchantTransactionLimitSchema.index({ createdAt: -1 });
merchantTransactionLimitSchema.index({ is_active: 1 });

module.exports = mongoose.model('merchant_transaction_limit', merchantTransactionLimitSchema);
