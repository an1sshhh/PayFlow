const crypto = require('crypto');

const mongoose = require('mongoose');

const Merchant = require('./merchant.js');

function makeid(length) {
	return crypto.randomBytes(length).toString('hex').slice(0, length);
}

const orderSchema = new mongoose.Schema(
	{
		trans_id: { type: String, unique: true },
		curr_code: { type: String },
		amount: { type: Number },
		prev_amount: { type: Number, default: 0 },
		desc: { type: String },
		merchant_order_token: { type: String },
		customer_email: { type: String },
		customer_mobile: { type: String },
		customer_first_name: { type: String },
		customer_last_name: { type: String },
		customer_document: { type: String },
		ord_title: { type: String },
		ord_image: { type: String },
		success_url: { type: String },
		fail_url: { type: String },
		pg_cancel_url: { type: String },
		usage: { type: String },
		api_key: { type: String },
		payment_type: { type: String },
		tabSelection: { type: String },
		status: { type: String, default: 'CREATED' },
		message: { type: String },
		supplier_message: { type: String },
		merchant: {
			id: { type: mongoose.Schema.Types.ObjectId, ref: 'merchant', required: true },
			name: { type: String, required: true },
			mid: { type: String, required: true },
		},
		acquirer_id: { type: String },
		acquirer_name: { type: String },
		acquirer_info: { type: Object },
		acquirer_type: { type: String },
		// _id of the mrt_card_token_details row for the card used on this
		// transaction. Written by vaultCardForOrder() when the card is tokenised,
		// so an order can be traced to its token without going through
		// xls_card_details.
		mrt_card_token_id: { type: String },
		payment_method_details: { type: Object },
		billing_details: { type: Object },
		coupon_code: { type: String },
		charge_amount: { type: Number },
		discount_details: { type: Object },
		fees_details: { type: Object },
		payment_service: [String],
		quick_payment_link: { type: String },
		bot_id: { type: mongoose.Schema.Types.ObjectId },
		bot_token: { type: String },
		customer_app_chat_id: { type: String },
		bot_send_status: { type: Boolean },
		additional_info: { type: Object },
		surcharge_details: { type: Object },
		save_method: { type: Object },
		parent_token: { type: String },
		recurring: { type: Boolean },
		recurring_date: { type: String },
		mask_email: { type: String },
		mask_mobile: { type: String },
		acq_fees_details: { type: Object },
		is_email_triggered: { type: Boolean, default: false },
		acquirer_transaction_id: { type: String },
		acquirer_status_url: { type: String },
		settlement_amount: { type: Number },
		net_amount: { type: Number },
		settlement_currency: { type: String },
		base_currency: { type: Number },
		platform_currency: { type: Number },
		ipaddress: { type: String },
		// The IP the merchant reports in the X-Client-Ip-Address header of the intent request. Self-reported, so it is kept
		// apart from `ipaddress`.
		x_client_ip_address: { type: String },
		lat: { type: String },
		long: { type: String },
		country: { type: String },
		is_settled: { type: String, default: 'N' },
		is_pii: { type: String },
		temp_order_id: { type: String },
		temp_hpp_id: { type: String },
		whitelabel_name: { type: Object },
		velocity_score: { type: Number },
		method: { type: String },
		payment_method: { type: String, default: 'automatic' },
		refunded_amount: { type: Number, default: 0 },
		billing_address: { type: String },
		billing_city: { type: String },
		billing_state: { type: String },
		billing_zip: { type: String },
		createdAt: { type: Date },
		updatedAt: { type: Date },
		callBackReceived: { type: Boolean, default: false },
		file_paths: {
			reconFile: { type: String, default: '' },
		},
		file_name: {
			reconFile: { type: String, default: '' },
		},
		fileStatus: {
			sftp: { type: Boolean, default: false }, // default value
			email: { type: Boolean, default: false }, // default value
		},
		authorizationCode: { type: String, default: null },
		status_check_count: { type: Number, default: 0 },
		failure_reason: {
			source: {
				type: String,
				enum: ['ACQUIRER', 'OUR_END', 'RISK', 'USER', 'UNKNOWN'],
				default: null,
			},
			code: { type: String, default: null }, // acquirer-specific decline code
			message: { type: String, default: null }, // human-readable reason
			action: { type: String, default: null }, // what the customer/merchant should do next
			step: { type: String, default: null }, // pipeline step that failed (e.g. 3DS, OTP, CAPTURE)
			raw: { type: Object, default: null }, // raw acquirer payload for debugging
		},
		mrt_card_bin: { type: Object },
		// N-Genius order.reference from the NI webhook for the EPP flow via UL NSL —
		// matched on merchantDefinedData.transactionId = temp_order_id
		ul_acquirer_transaction_id: { type: String },
		// Card charged on a seamless transaction. Written by AcquirerFactory before
		// every seamless createOrder (see shared/utils/cardBin.js).
		card_details: {
			card_bin: { type: String }, // first 8 digits
			card_type: { type: String }, // card brand (VISA, MASTERCARD, AMEX, MADA…), see detectCardBrand
		},
	},
	{ timestamps: true } // Enable automatic timestamps by default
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

orderSchema.pre('save', async function (next) {
	//NOSONAR
	let prefix = '';
	let merchantTimezone = null;
	const now = new Date();

	try {
		if (!this.merchant || typeof this.merchant !== 'object' || !this.merchant.id) {
			throw new Error('Merchant is not defined or does not have an ID.');
		}

		// Single DB call for both prefix & timezone
		const m = await Merchant.findById(this.merchant.id, { prefix: 1, timezone: 1 }).lean();
		if (m?.prefix) prefix = m.prefix;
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

		// Handle trans_id generation
		if (this.isNew) {
			// If Indigo sends a txn_id, use it as trans_id
			if (this.additional_info?.txn_id) {
				this.trans_id = this.additional_info.txn_id; //indigo
			} else {
				// Default generation path
				const raw = [
					now.getFullYear().toString().slice(-2),
					now.getMonth() + 1, // month is 0-based, so +1
					now.getDate(),
					now.getTime(),
					makeid(2),
				].join('');

				const hash = crypto.createHash('sha256').update(raw).digest('hex');
				this.trans_id = (prefix + hash).substring(0, 12).toLowerCase();
			}
		}

		return next();
	} catch (error) {
		console.error('Error in order pre-save hook:', error);

		// Fallback path
		const raw = [
			now.getFullYear().toString().slice(-2),
			now.getMonth() + 1,
			now.getDate(),
			now.getTime(),
			makeid(2),
		].join('');
		const hash = crypto.createHash('sha256').update(raw).digest('hex');

		// Handle trans_id in fallback
		if (this.isNew) {
			if (this.additional_info?.txn_id) {
				this.trans_id = this.additional_info.txn_id; //indigo
			} else if (!this.trans_id) {
				this.trans_id = hash.substring(0, 12).toLowerCase();
			}
		} else if (!this.trans_id) {
			this.trans_id = hash.substring(0, 12).toLowerCase();
		}

		// In error case, let MongoDB handle timestamps automatically

		return next(error);
	}
});

// Optimized indexes based on API query patterns
// 1. Intent API: Check duplicate by merchant.id + merchant_order_token
orderSchema.index({ 'merchant.id': 1, merchant_order_token: 1 }, { unique: true });

// 2. Status Check API: Lookup by trans_id or _id or merchant_order_token with merchant verification
// `trans_id` already has a unique index defined on the schema path; avoid creating a second identical index.
orderSchema.index({ 'merchant.mid': 1, trans_id: 1 });
orderSchema.index({ 'merchant.mid': 1, merchant_order_token: 1 });

// 3. Capture/Response API: Lookup by _id (covered by default _id index)

// 4. Webhook/Callback: Lookup by acquirer_transaction_id
orderSchema.index({ acquirer_transaction_id: 1 });

// 5. Parent order queries (recurring payments)
orderSchema.index({ parent_token: 1 });

// 6. Status-based queries with time sorting (reports, dashboard)
orderSchema.index({ 'merchant.id': 1, status: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });

// 6b. Merchant transaction-limit aggregation: CAPTURED orders per merchant/mid
// by creation time (daily/weekly/... period windows).
orderSchema.index({ 'merchant.mid': 1, status: 1, createdAt: -1 });

// 7. Time-based queries for reports
orderSchema.index({ createdAt: -1 });

// 8. Customer queries
orderSchema.index({ customer_email: 1 });
orderSchema.index({ customer_mobile: 1 });

// 9. Settlement queries
orderSchema.index({ is_settled: 1, 'merchant.id': 1 });

// BIN reporting / filtering on seamless transactions
orderSchema.index({ 'card_details.card_bin': 1 }, { sparse: true });

module.exports = mongoose.model('orders', orderSchema);
