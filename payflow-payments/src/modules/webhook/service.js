const acquirerModel = require('../../database/models/acquirer');
const orderModel = require('../../database/models/order');

async function handleQPayWebhook(payload) {
	if (String(payload.response_code) !== '0') {
		return { status: false, message: 'Invalid response_code' };
	}

	const order = await orderModel.findOne({ trans_id: payload.order_id });
	if (!order) return { status: false, message: 'No record found' };

	await orderModel.updateOne(
		{ trans_id: payload.transactionRefId },
		{ $set: { status: 'CAPTURED', supplier_message: JSON.stringify(payload) } }
	);

	return { status: true, message: 'Success' };
}

async function handleGenericWebhook(payload) {
	const order = await orderModel.findOne({ trans_id: payload.order_id });
	if (!order) return { status: false, message: 'No record found' };

	const acquirer = await acquirerModel.findOne({ _id: order.acquirer_id });
	if (!acquirer) return { status: false, message: 'No Acquirer found' };

	const integration = require('../integration/acquirer/' + acquirer.type.replace('.', '/'));
	const result = await integration.acquirer_webhook({ body: payload });

	if (!result?.status) return { status: false, message: 'Webhook failed' };
	return { status: true, message: 'Success' };
}

module.exports = { handleQPayWebhook, handleGenericWebhook };
