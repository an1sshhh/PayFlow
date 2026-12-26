const mongoose = require('mongoose');

const Merchant = require('./merchant.js');
const Order = require('./order.js');

// A Capillary voucher issued against the redemption (Juspay reward_details.voucher_info)
const voucherInfoSchema = new mongoose.Schema(
	{
		voucher_value: { type: mongoose.Schema.Types.Mixed },
		voucher_code: { type: String },
		voucher_redemption_id: { type: String },
		bank_name: { type: String },
		bank_code: { type: String },
	},
	{ _id: false }
);

const xlsPointsSchema = new mongoose.Schema(
	{
		orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'orders', required: true },
		points: { type: Number },
		used: { type: Number },
		numberofpointsredeemed: { type: Number },
		ratio: { type: Number },
		IsRedeem: { type: Boolean, default: false },
		IsRedeemProcessing: { type: Boolean, default: false },
		IsCancel: { type: Boolean, default: false },
		refId: { type: String },
		entityid: { type: String },
		isPointConversion: { type: Boolean, default: false },
		destination: {
			type: {
				type: String,
			},
			id: { type: String },
			name: { type: String, required: true },
			logo: { type: String },
			currency: { type: String, required: true },
			conversion_ratio: { type: Number },
			partner_landing_cost_ratio: { type: Number },
			point_aed_ratio: { type: Number },
		},
		pointValue: { type: Number },
		conversionType: { type: String },
		requestID: { type: String, default: '' },
		cancel_points: { type: Number, default: 0 },
		remaining_cancel_points: { type: Number, default: null },
		voucher_info: { type: [voucherInfoSchema], default: undefined },
	},
	{ timestamps: true }
);

/**
 * Return the offset (in minutes) between UTC and the given IANA timezone at `date`.
 */
function getTimezoneOffsetToUTC(date, targetTimeZone) {
	// Create a date in the target timezone
	// Get what time it would be in the target timezone
	const targetTime = new Date(date.toLocaleString('en-US', { timeZone: targetTimeZone }));
	const localTime = new Date(date.toLocaleString('en-US'));

	// Calculate the difference in minutes
	const offsetMinutes = (targetTime.getTime() - localTime.getTime()) / (1000 * 60);

	return offsetMinutes;
}

xlsPointsSchema.pre('save', async function (next) {
	//NOSONAR
	let merchantTimezone = null;
	const now = new Date();

	try {
		// DB call for timezone
		const o = await Order.findById(this.orderId, { merchant: 1 }).lean();
		const m = await Merchant.findById(o.merchant.id, { timezone: 1 }).lean();
		if (m?.timezone) merchantTimezone = m.timezone;

		// Only apply custom timezone logic if merchant has a timezone
		if (merchantTimezone) {
			const offsetMinutes = getTimezoneOffsetToUTC(now, merchantTimezone);

			// Adjust the time to store as if it's in the merchant's timezone
			const timezoneAdjustedTime = new Date(now.getTime() + offsetMinutes * 60_000);

			// Apply custom timezone for timestamps
			if (this.isNew) {
				this.createdAt = timezoneAdjustedTime;
			}
			this.updatedAt = timezoneAdjustedTime;
		} else {
			// Don't set createdAt/updatedAt manually - let MongoDB handle it
		}

		return next();
	} catch (error) {
		console.error('Error in xlsPoints pre-save hook:', error);
		// In error case, let MongoDB handle timestamps automatically
		return next(error);
	}
});

// Optimized indexes for xlsPoints queries
// 1. Primary lookup by orderId (most common - status check, capture)
xlsPointsSchema.index({ orderId: 1 });

// 2. Reference ID lookups
xlsPointsSchema.index({ refId: 1 });

// 3. Entity ID lookups (balance queries)
xlsPointsSchema.index({ entityid: 1 });

// 4. Request ID lookups
xlsPointsSchema.index({ requestID: 1 });

// 5. Redeem/Cancel status queries
xlsPointsSchema.index({ IsRedeem: 1, orderId: 1 });
xlsPointsSchema.index({ IsCancel: 1, orderId: 1 });

// 6. Compound query for order points status
xlsPointsSchema.index({ orderId: 1, IsRedeem: 1, IsCancel: 1 });

// 8. Atomic redemption lock index (IsRedeemProcessing CAS query)
xlsPointsSchema.index({ orderId: 1, IsRedeem: 1, IsRedeemProcessing: 1, IsCancel: 1 });

// 7. Time-based queries
xlsPointsSchema.index({ createdAt: -1 });

module.exports = mongoose.model('xlsPoints', xlsPointsSchema);
