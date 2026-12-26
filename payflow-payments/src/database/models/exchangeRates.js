const mongoose = require('mongoose');

const exchangeRatesSchema = new mongoose.Schema(
	{
		base_currency: { type: String },
		target_currency: { type: String },
		buy_rate: { type: String },
		sell_rate: { type: String },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('exchange_rate', exchangeRatesSchema);
