const mongoose = require('mongoose');

const binStorage = new mongoose.Schema(
	{
		bin: {
			type: Number,
			required: true,
			unique: true,
		},
		card_type: {
			type: String,
		},
		type: {
			type: String,
			enum: ['POINT', 'CASH'],
			required: true,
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

module.exports = mongoose.model('binStorage', binStorage);
