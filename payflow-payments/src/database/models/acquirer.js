const mongoose = require('mongoose');

function capitalizeFirstLetter(v) {
	return v.toUpperCase();
}

const acquirerSchema = new mongoose.Schema(
	{
		code: {
			type: String,
			required: true,
			max: 100,
			unique: true,
			get: capitalizeFirstLetter,
		},
		name: { type: String, required: true },
		type: { type: String },
		basecurrency: { type: String },
		allowedcurrency: { type: Object },
		services: { type: Object },
		tdr: { type: Object },
		tax: { type: Object },
		setupcost: { type: String, default: '0' },
		maintenance_cost: { type: String, default: '0' },
		rolling_reserve: { type: String, default: '0' },
		rolling_reserve_type: { type: String, default: 'percent' },
		rolling_reserve_days: { type: Number, default: 30 },
		refund_fees: { type: Number, default: 0 },
		chargeback_fees: { type: Number, default: 0 },
		settlement_cycle: { type: Number, default: 1 },
		week_start: { type: String, default: 'Mon' },
		week_days: { type: Number, default: 5 },
		mops: { type: [String] },
		status: { type: Boolean },
		credential: { type: [mongoose.Schema.Types.Mixed] },
		status_mapping: { type: Object },
		pay_type: { type: String },
		maxDowntimeCount: { type: Number, default: 5 },
	},
	{ timestamps: true }
);

// Optimized indexes for acquirer queries
// 1. Primary lookup by code
acquirerSchema.index({ code: 1 }, { unique: true });

// 2. Active acquirer filtering
acquirerSchema.index({ status: 1 });

// 3. Type-based routing (seamless/non-seamless)
acquirerSchema.index({ type: 1 });

// 4. Name-based lookups
acquirerSchema.index({ name: 1 });

module.exports = mongoose.model('Acquirer', acquirerSchema);
