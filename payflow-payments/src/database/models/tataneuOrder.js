const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const orderSchema = Schema({
	user: {
		type: Schema.Types.ObjectId,
		ref: 'User',
	},
	cart: {
		totalQty: {
			type: Number,
			default: 0,
			required: true,
		},
		totalCost: {
			type: Number,
			default: 0,
			required: true,
		},
		currencyCost: {
			type: Number,
			default: 0,
			required: true,
		},
		neuCoinsCost: {
			type: Number,
			default: 0,
			required: true,
		},
		items: [
			{
				productId: {
					type: mongoose.Schema.Types.ObjectId,
					ref: 'Product',
				},
				qty: {
					type: Number,
					default: 0,
				},
				price: {
					type: Number,
					default: 0,
				},
				title: {
					type: String,
				},
				productCode: {
					type: String,
				},
			},
		],
	},
	address: {
		type: String,
		required: true,
	},
	paymentId_points: {
		orderId: {
			type: String,
		},
		cost: {
			type: Number,
			default: 0,
		},
		currency: {
			type: String,
		},
		pgTransactionId: {
			type: String,
		},
	},
	paymentId_currency: {
		orderId: {
			type: String,
		},
		cost: {
			type: Number,
			default: 0,
		},
		currency: {
			type: String,
		},
		pgTransactionId: {
			type: String,
		},
	},
	createdAt: {
		type: Date,
		default: Date.now,
	},
	Delivered: {
		type: Boolean,
		default: false,
	},
	coupon_code: {
		type: String,
	},
	coupon_price: {
		type: String,
	},
});

module.exports = mongoose.model('Tataneu_Order', orderSchema);
