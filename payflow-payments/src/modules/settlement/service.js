const order = require('../../database/models/order');

module.exports.executeUnsettledOrders = async () => {
	await order.find({ settlement_currency: null, status: 'CAPTURED' }).limit(1000);
};
