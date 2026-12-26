const mongoose = require('mongoose');

const restrictMobileSchema = new mongoose.Schema(
	{
		value: { type: String, required: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('restrictmobilenumber', restrictMobileSchema);
