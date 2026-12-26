const mongoose = require('mongoose');

const binSchema = new mongoose.Schema(
	{
		digits: {
			type: Number,
			required: true,
			unique: true,
		},
		type: {
			type: String,
		},
		card_type: {
			type: String,
			enum: ['POINT', 'CASH', 'MADA'],
		},
		brand: {
			type: String,
		},
		bank: {
			type: String,
		},
		scheme: {
			type: String,
		},
	},
	{
		timestamps: true,
	}
);

module.exports = mongoose.model('binlist', binSchema);
