const mongoose = require('mongoose');

const seamlessOrderSchema = new mongoose.Schema(
	{
		form: { type: Object },
		type: { type: String },
		action_url: { type: String },
		order_id: { type: String },
		method: { type: String },
		retry: { type: Boolean, default: false },
	},
	{ timestamps: true }
);
module.exports = mongoose.model('seamless_orders', seamlessOrderSchema);
