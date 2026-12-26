const mongoose = require('mongoose');
const utrSchema = new mongoose.Schema(
	{
		orderid: {
			type: String,
		},
		utrid: {
			type: String,
		},
		status: {
			type: Boolean,
		},
		description: {
			type: String,
		},
	},
	{
		timestamps: true,
	}
);

module.exports = mongoose.model('utr_confirmation', utrSchema);
