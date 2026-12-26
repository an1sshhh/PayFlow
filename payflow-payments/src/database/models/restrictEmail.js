const mongoose = require('mongoose');

const restrictEmailSchema = new mongoose.Schema(
	{
		value: { type: String, required: true },
		expiry: { type: Number, default: 0 }, // Unix timestamp for expiry
	},
	{ timestamps: true }
);

// Model Export
module.exports = mongoose.model('restrictemail', restrictEmailSchema);
