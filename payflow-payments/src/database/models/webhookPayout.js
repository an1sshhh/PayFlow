const mongoose = require('mongoose');

const webhookPayoutExSchema = new mongoose.Schema(
	{
		orders: Number,
		status: String,
	},
	{
		timestamps: true,
	}
);
webhookPayoutExSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });
module.exports = mongoose.model('webhooks_payout_ex', webhookPayoutExSchema);
