const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const pre_order_Schema = Schema({
	order_id: {
		type: String,
		required: true,
	},
	order_data: {
		type: Object,
		required: true,
	},
	cart_data: {
		type: Object,
		required: true,
	},
	pg_order_data: {
		type: Object,
		required: true,
	},
	createdAt: {
		type: Date,
		default: Date.now,
	},
});

module.exports = mongoose.model('Tataneu_Pre_Order_Data', pre_order_Schema);
