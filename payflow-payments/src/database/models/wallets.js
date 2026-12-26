const mongoose = require('mongoose');

const walletsSchema = new mongoose.Schema(
	{
		code: { type: String, required: true, max: 100, unique: true, get: capitalizeFirstLetter },
		name: { type: String, required: true },
		image: {
			data: { type: Buffer },
			contentType: { type: String },
		},
		status: { type: Boolean },
	},
	{ timestamps: true }
);

function capitalizeFirstLetter(v) {
	return v.toUpperCase();
}

module.exports = mongoose.model('wallets', walletsSchema);
