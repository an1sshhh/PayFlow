const mongoose = require('mongoose');

const merchant = require('./merchant');

const refundSchema = new mongoose.Schema(
  {
    trans_id: {
      type: String,
    },
    unique_request_id: {
      type: String,
    },
    reason: {
      type: String,
    },
    amount: {
      type: Number,
    },
    total_amount: {
      type: Number,
    },
    remaining_amnt: {
      type: Number,
    },
    status: {
      type: String,
    },
    currency: {
      type: String,
    },
    acq_refund_id: {
      type: String,
    },
    mrt_refund_id: {
      type: String,
      default: '',
    },
    acquirer_status_code: {
      type: String,
      default: '',
    },
    cancel_points: {
      type: Number,
      default: 0,
    },
    requestID: { type: String, default: '' },
    remaining_cancel_points: {
      type: Number,
      default: null,
    },
    raw_response: {
      type: Object,
      default: {},
    },
    mid:{
      type: String,
    },
    createdAt: { type: Date },
    updatedAt: { type: Date },
  },
  {
    timestamps: true, // Enable automatic timestamps by default
  }
);

/**
 * Return the offset (in minutes) between UTC and the given IANA timezone at date.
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

refundSchema.pre('save', async function (next) {
  let merchantTimezone = null;
  const now = new Date();

  try {
    // Try to get merchant timezone if trans_id is available
    if (this.trans_id) {
      const order = await mongoose.model('orders').findOne({ trans_id: this.trans_id }, { merchant: 1 });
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
    console.error('[Refund] Error in pre-save hook:', error);
    // In error case, let MongoDB handle timestamps automatically
    return next(error);
  }
});

module.exports = mongoose.model('refund', refundSchema);