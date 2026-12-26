const mongoose = require('mongoose');

const webhookSchema = new mongoose.Schema(
	{
		order_id: String,
		data: Object,
		prev_status: Object,
		webhook_resp: Object,
		webhook_id: String,
		status: Boolean,
	},
	{
		timestamps: true,
	}
);
webhookSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });
module.exports = mongoose.model('webhook_calls', webhookSchema);
