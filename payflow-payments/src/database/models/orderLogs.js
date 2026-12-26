const mongoose = require('mongoose');

const orderLogsSchema = new mongoose.Schema(
	{
		orderid: { type: String, required: true },
		title: { type: String, required: true },
		rawdata: { type: mongoose.Schema.Types.Mixed, required: true },
	},
	{ timestamps: true }
);

// Ensure indexes are properly defined
orderLogsSchema.index({ createdAt: -1 });
orderLogsSchema.index({ createdAt: 1 }, { expireAfterSeconds: 1296000 });

module.exports = mongoose.model('order_logs', orderLogsSchema);
