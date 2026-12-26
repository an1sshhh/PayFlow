const mongoose = require('mongoose');

const statusCodesSchema = new mongoose.Schema(
	{
		code: { type: String, required: true, max: 25, unique: true, get: capitalizeFirstLetter },
		desc: { type: String, required: true },
		abbreviation: { type: String, required: true },
		message: { type: String },
		status: { type: Boolean },
	},
	{ timestamps: true }
);

function capitalizeFirstLetter(v) {
	return v.toUpperCase();
}

module.exports = mongoose.model('status_codes', statusCodesSchema);
