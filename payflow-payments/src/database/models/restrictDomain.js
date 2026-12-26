const mongoose = require('mongoose');

const restrictDomainSchema = new mongoose.Schema(
	{
		value: { type: String, required: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('restrictdomain', restrictDomainSchema);
