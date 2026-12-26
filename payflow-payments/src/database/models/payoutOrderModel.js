const crypto = require('crypto');

const mongoose = require('mongoose');

const merchant = require('./merchant');

function makeid(length) {
	return crypto.randomBytes(length).toString('hex').slice(0, length);
}

const orderSchema = new mongoose.Schema(
	{
		trans_id: { type: String, unique: true },
		curr_code: { type: String },
		amount: { type: Number },
		purpose: { type: String },
		queue_if_low_balance: { type: Boolean },
		reference_id: { type: String },
		narration: { type: String },
		customer_id: { type: String },
		phonenumber: { type: String },
		acquirer_id: { type: mongoose.Schema.Types.ObjectId },
		acquirer_name: { type: String },
		acquirer_info: { type: Object },
		transfer_type: { type: Object },
		acqtxnid: { type: String, default: '' },
		merchant: { type: Object },
		status: { type: String, default: 'INPROGRESS' },
		request_ip: String,
		message: { type: String, default: '' },
		supplier_message: { type: String, default: '' },
		process_status: { type: String, default: 'UNPROCESSED' },
		order_counter: { type: Number },
		acquirer_token: { type: Object },
		transferDetails: { type: Object },
		seq_no: { type: String },
		merchant_order_token: { type: String, unique: true },
		cust_phone: { type: String },
		cust_email: { type: String },
		cust_mobile: { type: String },
		cust_first_name: { type: String },
		cust_last_name: { type: String },
		ord_title: { type: String },
		ord_image: { type: String },
		success_url: { type: String },
		fail_url: { type: String },
		pg_cancel_url: { type: String },
		api_key: { type: String },
		is_pii: { type: String },
	},
	{ timestamps: true }
);

orderSchema.pre('save', async function (next) {
	if (this.isNew) {
		const now = new Date();
		const merchant_prefix = await merchant.findById(this.merchant.id, { prefix: 1 });
		const raw = [
			now.getFullYear().toString().slice(-2),
			now.getMonth() + 1, // month is 0-based, so +1
			now.getDate(),
			now.getTime(),
			makeid(2),
		].join('');
		const hash = crypto.createHash('sha256').update(raw).digest('hex');
		this.trans_id = (merchant_prefix.prefix + hash).substring(0, 12).toLowerCase();
	}
	next();
});
orderSchema.index({ createdAt: -1 });
orderSchema.index({ status: 1 });
orderSchema.index({ merchant_order_token: 1 });
module.exports = mongoose.model('payout_orders', orderSchema);
