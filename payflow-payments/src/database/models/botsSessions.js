const mongoose = require('mongoose');

const botsSessionsSchema = new mongoose.Schema(
	{
		token: String,
		chat_id: String,
		session_active: { type: Boolean, default: true },
		chat_step: String,
		merchant_id: { type: mongoose.Schema.Types.ObjectId, ref: 'merchant' },
		bots_id: { type: mongoose.Schema.Types.ObjectId, ref: 'bots' },
		amount: String,
		customer_first_name: String,
		customer_last_name: String,
		customer_email: String,
		customer_mobile: String,
		upi_id: String,
		confirmation: String,
		app_name: { type: String, default: 'TELEGRAM' },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('bots_sessions', botsSessionsSchema, 'bots_sessions');
