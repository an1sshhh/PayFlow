const mongoose = require('mongoose');

const botsSchema = new mongoose.Schema(
	{
		token: { type: String, unique: true },
		name: String,
		api_key: String,
		merchant_id: { type: mongoose.Schema.Types.ObjectId, ref: 'merchant' },
		app_name: { type: String, default: 'TELEGRAM' },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('bots', botsSchema, 'bots');
