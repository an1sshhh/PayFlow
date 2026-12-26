const mongoose = require('mongoose');

const quick_link_plugin = require('../../shared/utils/quick_link_plugin');

const payment_linksSchema = new mongoose.Schema(
	{
		merchant: { type: String },
		terminal: { type: String },
		description: { type: String },
		email: { type: String },
		phone: { type: String },
		first_name: { type: String },
		last_name: { type: String },
		amount: Number,
		expire_time: { type: String },
		expire_in: { type: String },
		type: { type: String },
		track: { type: String },
		status: { type: Boolean, default: true },
		note: { type: String },
	},
	{ timestamps: true }
);

payment_linksSchema.plugin(quick_link_plugin);
module.exports = mongoose.model('payment_links', payment_linksSchema);
