const mongoose = require('mongoose');

const couponSchema = new mongoose.Schema(
	{
		order_id: { type: Object, unique: true },
		coupon_id: { type: Object },
		utilize_amnt: { type: Number },
		status: { type: String, default: 'hold' },
	},
	{ timestamps: true }
);

function capitalizeFirstLetter(v) {
	return v.toUpperCase();
}

module.exports = mongoose.model('coupon_txn', couponSchema);
