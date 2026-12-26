const mongoose = require('mongoose');

const cardSchema = new mongoose.Schema(
	{
		code: { type: String, required: true, max: 100, unique: true, get: capitalizeFirstLetter },
		name: { type: String, required: true },
		image: {
			data: { type: Buffer },
			contentType: { type: String },
		},
		type: { type: String, required: true },
		status: { type: Boolean },
	},
	{ timestamps: true }
);

function capitalizeFirstLetter(v) {
	return v.toUpperCase();
}

module.exports = mongoose.model('cards', cardSchema);
