const mongoose = require('mongoose');

const restrictIssuerCountrySchema = new mongoose.Schema(
	{
		value: { type: String, required: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('restrictissuercountry', restrictIssuerCountrySchema);
