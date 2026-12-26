const mongoose = require('mongoose');

const bankSchema = new mongoose.Schema(
	{
		code: { type: String, required: true, max: 100, unique: true, get: capitalizeFirstLetter },
		offer_desc: { type: String, required: true },
		banner: {
			data: { type: Buffer },
			contentType: { type: String },
		},
		terms: String,
		startfrom: Date,
		endon: Date,
		amount_threshold: Number,
		count_threshold: Number,
		rules: [Object],
		taget_audience: [Object],
		outcome: [Object],
		status: { type: Boolean },
	},
	{ timestamps: true }
);

function capitalizeFirstLetter(v) {
	return v.toUpperCase();
}

module.exports = mongoose.model('coupons', bankSchema);
