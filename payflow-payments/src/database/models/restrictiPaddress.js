const mongoose = require('mongoose');

const restrictIPAddressSchema = new mongoose.Schema(
	{
		value: {
			type: String,
			required: true,
		},
	},
	{
		timestamps: true,
	}
);

module.exports = mongoose.model('restrictipaddress', restrictIPAddressSchema);
