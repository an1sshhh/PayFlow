const mongoose = require('mongoose');

const razorpay_headerSchema = new mongoose.Schema(
	{
		header: {
			type: Object,
		},
		type: {
			type: String,
		},
	},
	{
		timestamps: true,
	}
);

module.exports = mongoose.model('razorpay_header', razorpay_headerSchema);
