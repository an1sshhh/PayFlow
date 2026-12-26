const mongoose = require('mongoose');

const merchant = require('./merchant');

const journeySchema = new mongoose.Schema(
	{
		orderid: { type: String },
		title: { type: String },
		useragent: { type: Object },
		ipaddress: { type: String },
		createdAt: { type: Date },
		updatedAt: { type: Date },
		failure_reason: {
			source: { type: String, enum: ['ACQUIRER', 'OUR_END', 'RISK', 'USER', 'UNKNOWN'], default: null },
			code: { type: String, default: null },
			message: { type: String, default: null },
			action: { type: String, default: null },
			step: { type: String, default: null },
			raw: { type: Object, default: null },
		},
	},
	{ timestamps: true } // Enable automatic timestamps by default
);

// Optimized indexes for orderJourney
// 1. Primary lookup by orderid
journeySchema.index({ orderid: 1 });

// 2. TTL index: expire after 15 days (1296000 seconds)
journeySchema.index({ createdAt: 1 }, { expireAfterSeconds: 1296000 });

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

journeySchema.pre('save', async function (next) {
	let merchantTimezone = null;
	const now = new Date();

	try {
		// Try to get merchant timezone if orderid is available
		if (this.orderid) {
			const order = await mongoose.model('orders').findOne({ _id: this.orderid }, { merchant: 1 });
			if (order?.merchant?.id) {
				const merchant_info = await merchant.findById(order.merchant.id, { timezone: 1 }).lean();
				if (merchant_info?.timezone) {
					merchantTimezone = merchant_info.timezone;
				}
			}
		}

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
		console.error('Error in order journey pre-save hook:', error);
		return next(error);
	}
});

module.exports = mongoose.model('order_journey', journeySchema);
