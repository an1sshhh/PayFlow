const mongoose = require('mongoose');

const restrictBinRangeSchema = new mongoose.Schema(
	{
		from: { type: Number, required: true },
		to: { type: Number, required: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('restrictbinrange', restrictBinRangeSchema);
