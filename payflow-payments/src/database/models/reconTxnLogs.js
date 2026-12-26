const mongoose = require('mongoose');

const reconTxnLogsSchema = new mongoose.Schema(
	{
		transaction_id: { type: String, required: true },
		merchant_order_token: { type: String, required: true },
		mid: { type: String },
		terminal_id: { type: String },
		amount: { type: Number },
		currency: { type: String },
		redeem_point: { type: Number },
		redeem_amount: { type: Number },
		status_code: { type: String },
		status: { type: String },
		txn_datetime: { type: Date },
		push_status: { type: String, enum: ['SUCCESS', 'UPDATED', 'FAILED'], required: true },
		message: { type: String },
		raw_input: { type: mongoose.Schema.Types.Mixed },
	},
	{ timestamps: true }
);

reconTxnLogsSchema.index({ transaction_id: 1, merchant_order_token: 1 });
reconTxnLogsSchema.index({ createdAt: -1 });

module.exports = mongoose.model('recon_txn_logs', reconTxnLogsSchema);
