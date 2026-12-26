const mongoose = require('mongoose');

const customerSchema = new mongoose.Schema(
	{
		email: { type: String },
		phone: { type: String },
		first_name: { type: String },
		last_name: { type: String },
		merchant: { type: String },
	},
	{ timestamps: true }
);

// Ensure unique constraint on email, phone, and merchant
customerSchema.index({ email: 1, phone: 1, merchant: 1 }, { unique: true });

module.exports = mongoose.model('customers', customerSchema);
