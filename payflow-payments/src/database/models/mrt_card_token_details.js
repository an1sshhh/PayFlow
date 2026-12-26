const mongoose = require('mongoose');
const mrtCardTokenDetailsSchema = new mongoose.Schema({
	payflow_id: { type: String },
	customer_id: { type: String, maxlength: 50 },
	reference_id: { type: String, maxlength: 50 },
	MID: { type: String, maxlength: 50 },
	card_token: { type: String, maxlength: 50 },
	card_token_exp: { type: Date },
	card_id: { type: String, maxlength: 50 },
	points: { type: Number, default: 0, min: 0 },
	card_token_ni: { type: String },
	// mask_card_details: { type: String, maxlength: 50 },
	// enc_card_details: { type: String, maxlength: 500 },
	is_blocked: { type: Boolean, default: false },
	// Tokens are created in a pending state while the payment is still in flight
	// and are only committed once the transaction reaches CAPTURED — see the
	// CAPTURED branch of processPaymentResponse() in modules/payment/service.js.
	// A payment that fails, is cancelled or never completes leaves the row
	// is_deleted: true, so it stays invisible to getToken / validate_token /
	// processCardTokenPayment and can never be charged.
	is_deleted: { type: Boolean, default: true },
	created_at: { type: Date, default: Date.now },
	updated_at: { type: Date, default: Date.now },
});
// Post-save hook to copy _id to payflow_id if not already set
mrtCardTokenDetailsSchema.post('save', async function (doc) {
	if (!doc.payflow_id) {
		doc.payflow_id = doc._id.toString();
		await doc.save(); // Save again to persist payflow_id
	}
});

module.exports = mongoose.model('mrt_card_token_details', mrtCardTokenDetailsSchema);
