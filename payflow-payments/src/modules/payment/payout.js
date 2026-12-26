const mongoose = require('mongoose');

const acquirers = require('../../database/models/acquirer');
const merchant = require('../../database/models/merchant');
const payout_order_model = require('../../database/models/payoutOrderModel');
const { AcquirerFactory } = require('./acquirers/AcquirerFactory.js');

exports.payout_order = async (order, merchant_info) => {
	let response;

	merchant_info.payout_acquirers = merchant_info.payout_acquirers.sort((a, b) => {
		return Number(a.proprity) - Number(b.proprity);
	});
	const acquirers_info = await acquirers.findById(merchant_info.payout_acquirers[0].name, {
		type: 1,
		services: 1,
		name: 1,
		credential: 1,
	});
	if (!acquirers_info) {
		throw new Error('Acquirer not found');
	}
	const [acq, mode] = (acquirers_info.type || '').split('.');
	const formattedMode = (mode || '').toUpperCase();
	const intgrt = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
	await payout_order_model.updateOne(
		{
			_id: order._id,
		},
		{
			acquirer_id: acquirers_info._id,
			acquirer_name: acquirers_info.name,
			acquirer_info: merchant_info.payout_acquirers[0].credential,
		}
	);
	let clone_order = JSON.parse(JSON.stringify(order));
	clone_order = {
		...clone_order,
		acquirer_id: acquirers_info._id,
		acquirer_name: acquirers_info.name,
		acquirer_info: merchant_info.payout_acquirers[0].credential,
	};
	clone_order._id = mongoose.Types.ObjectId(clone_order._id);
	let integration_resp = await intgrt.payoutTransaction(clone_order, merchant_info);
	response = integration_resp;

	return {
		response,
		acquirer_data: {
			acquirer_id: acquirers_info._id,
			acquirer_name: acquirers_info.name,
			acquirer_info: merchant_info.payout_acquirers[0].credential,
		},
	};
};

exports.payout_check_status = async (obj) => {
	let merchant_details = null;
	const { order, merchant_info } = obj;
	merchant_details = merchant_info;
	const acquirers_info = await acquirers.findOne(
		{
			_id: order.acquirer_id,
		},
		{
			type: 1,
			services: 1,
			name: 1,
		}
	);
	if (!merchant_details) {
		merchant_details = await merchant.findById(order.merchant.id);
	}
	merchant_details.acquirers = merchant_details.payout_acquirers.sort((a, b) => {
		return a.proprity - b.proprity;
	});
	const [acq, mode] = (acquirers_info.type || '').split('.');
	const formattedMode = (mode || '').toUpperCase();
	const intgrt = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
	try {
		return await intgrt.payoutTransactionStatus(order, merchant_details);
	} catch (err) {
		console.log('Error in payout_check_status:', err);
	}
};

