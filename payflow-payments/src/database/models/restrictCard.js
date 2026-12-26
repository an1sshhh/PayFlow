const mongoose = require('mongoose');

const restrictCardSchema = new mongoose.Schema(
	{
		value: { type: String, required: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('restrictcard', restrictCardSchema);
