const mongoose = require('mongoose');

const contactSchema = new mongoose.Schema(
	{
		name: { type: String, required: true },
		type: { type: String, required: true },
		phone: { type: String, required: true },
		email: { type: String, required: true },
		acc_no: { type: String, required: true },
		ifsc: { type: String, required: true },
		account_holder_name: { type: String, required: true },
		mode: { type: String, required: true },
		note: { type: String, required: true },
		merchant: { type: String },
		customer_id: { type: String }
	},
	{ timestamps: true }
);

module.exports = mongoose.model('contact', contactSchema);
