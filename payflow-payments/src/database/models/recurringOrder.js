const mongoose = require('mongoose');

const recurringSchema = new mongoose.Schema(
	{
		customer_id: {
			type: String,
		},
		recurring_amount: {
			type: Number,
		},
		recurring_currency: {
			type: String,
		},
		recurring_date: {
			type: String,
		},
		card_id: {
			type: String,
		},
		status: {
			type: Boolean,
		},
	},
	{
		timestamps: true,
	}
);
module.exports = mongoose.model('recurring_order', recurringSchema);
