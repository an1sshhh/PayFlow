const mongoose = require('mongoose');

const restrictUPISchema = new mongoose.Schema(
	{
		value: { type: String, required: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('restrictupi', restrictUPISchema);
