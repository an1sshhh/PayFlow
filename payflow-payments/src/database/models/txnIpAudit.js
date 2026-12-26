const mongoose = require('mongoose');

const TXN_IP_AUDIT_TYPES = Object.freeze({
	INTENT: 'intent',
	REFUND: 'refund',
	BALANCE_INQUIRY: 'balance_inquiry',
	POINTS_REDEEM: 'points_redeem',
	CANCEL_REDEEM: 'cancel_redeem',
});

// Outcome of the merchant's IP whitelisting check for the request.
const TXN_IP_AUDIT_COMMENTS = Object.freeze({
	IP_WHITELISTED: 'IP whitelisted',
	IP_NOT_WHITELISTED: 'IP not whitelisted',
	IP_WHITELIST_NOT_CONFIGURED: 'IP whitelisting not configured',
});

const txnIpAuditSchema = new mongoose.Schema(
	{
		type: { type: String, enum: Object.values(TXN_IP_AUDIT_TYPES), required: true },
		mid: {
			type: String,
			required: true,
			maxlength: 100,
		},
		trans_id: { type: String },
		merchant_order_token: { type: String },
		comment: { type: String, enum: Object.values(TXN_IP_AUDIT_COMMENTS) },
		user_agent_details: {
			// Client first, then each proxy hop, then the socket peer.
			ip_address: { type: [String], default: undefined },
			// The IP the caller reports in its X-Client-Ip-Address header. Self-reported, so it is kept apart from the chain above.
			x_client_ip_address: { type: String },
			client: {
				name: { type: String },
				version: { type: String },
				type: { type: String },
			},
			os: {
				name: { type: String },
				version: { type: String },
			},
			device: {
				type: { type: String },
				vendor: { type: String },
				model: { type: String },
			},
		},
	},
	{
		// Audit rows are insert-only; Mongo stores Date as UTC, so no timezone shifting here.
		timestamps: { createdAt: 'created_at', updatedAt: false },
		versionKey: false,
	}
);

txnIpAuditSchema.index({ trans_id: 1, created_at: -1 });
txnIpAuditSchema.index({ mid: 1, merchant_order_token: 1 });
txnIpAuditSchema.index({ created_at: -1 });

module.exports = mongoose.model('txn_ip_audit_logs', txnIpAuditSchema);
module.exports.TXN_IP_AUDIT_TYPES = TXN_IP_AUDIT_TYPES;
module.exports.TXN_IP_AUDIT_COMMENTS = TXN_IP_AUDIT_COMMENTS;
