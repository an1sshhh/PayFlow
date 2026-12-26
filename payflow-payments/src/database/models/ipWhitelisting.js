const mongoose = require('mongoose');

const ip_whitelistingSchema = new mongoose.Schema(
	{
		merchant: { type: String },
		merchant_id: { type: String },
		type: String,
		value: String,
		from: String,
		to: String,
	},
	{ timestamps: true }
);

module.exports = mongoose.model('merchant_ip_whitelisting', ip_whitelistingSchema);
