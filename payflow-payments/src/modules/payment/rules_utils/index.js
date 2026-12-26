const mongoose = require('mongoose');

const merchant = require('../../../database/models/merchant.js');
const order_model = require('../../../database/models/order.js');

function getStartOfDay() {
	const now = new Date();
	now.setHours(0, 0, 0, 0);
	return now;
}

module.exports.daily_limit_amount = async function (data) {
	const resp = await order_model.aggregate([
		{
			$match: {
				createdAt: {
					$gte: getStartOfDay(),
				},
				status: 'CAPTURED',
				'merchant.id': data.merchant_info._id,
			},
		},
		{
			$group: {
				_id: null,
				amount: { $sum: '$amount' },
			},
		},
	]);

	let response = {
		acquirer: data.schema.acquirer,
		// skip: true,
		// false_pass:true
	};

	if (!resp.length) {
		response.value = Number(data.order.amount);
		return response;
	}
	response.value = Number(resp[0].amount) / 100 + Number(data.order.amount);
	return response;
};

module.exports.failed_transaction = async function (data) {
	const resp = await order_model.aggregate([
		{
			$match: {
				createdAt: {
					$gte: getStartOfDay(),
				},
				status: { $ne: 'CAPTURED' },
				'merchant.id': data.merchant_info._id,
			},
		},
		{
			$group: {
				_id: null,
				count: { $sum: 1 },
			},
		},
	]);

	let response = {
		acquirer: data.schema.acquirer,
		skip: true,
		// false_pass: true,
	};

	if (!resp.length) {
		response.value = 0;
		return response;
	}

	response.value = resp[0].count;
	return response;
};

module.exports.number_of_orders = async function (data) {
	const acquirer_info = data.merchant_info.acquirers.filter((acq) => acq.name == data.schema.acquirer)[0];

	let response = {
		acquirer: data.schema.acquirer,
	};

	if (!acquirer_info) {
		response.value = 0;
		return response;
	}

	response.value = acquirer_info.count + 1 || 1;
	if (data.operator != '>=' && data.operator != '>' && acquirer_info.count > data.value) {
		await merchant.updateOne(
			{
				_id: mongoose.Types.ObjectId(data.merchant_info._id),
			},
			{
				'acquirers.$[].count': 0,
			}
		);
		data.merchant_info.acquirers.map((acq) => (acq.count = 0));
	}
	return response;
};
