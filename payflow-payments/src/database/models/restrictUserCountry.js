const mongoose = require('mongoose');

const restrictUserCountrySchema = new mongoose.Schema(
	{
		value: { type: String, required: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('restrictusercountry', restrictUserCountrySchema);
