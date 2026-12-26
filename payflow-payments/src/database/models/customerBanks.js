const mongoose = require('mongoose');

const customerBanksSchema = new mongoose.Schema(
	{
		email: { type: String },
		phone: { type: String },
		first_name: { type: String },
		last_name: { type: String },
	},
	{ timestamps: true }
);
customerBanksSchema.index({ email: 1, phone: 1 }, { unique: true });
module.exports = mongoose.model('customer_banks', customerBanksSchema);
