const mongoose = require('mongoose');

const bankSchema = new mongoose.Schema(
	{
		code: { type: String, required: true, max: 100, unique: true, get: capitalizeFirstLetter },
		name: { type: String, required: true },
		image: {
			data: { type: Buffer },
			contentType: { type: String },
		},
		ispopular: { type: Boolean },
		status: { type: Boolean },
	},
	{ timestamps: true }
);

function capitalizeFirstLetter(v) {
	return v.toUpperCase();
}

module.exports = mongoose.model('banks', bankSchema);
