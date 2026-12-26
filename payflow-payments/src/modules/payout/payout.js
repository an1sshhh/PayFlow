const acquirers = require("../../../src/database/models/acquirer");
const payout_order_model = require("../../../src/database/models/payoutOrderModel");
const mongoose = require("mongoose");
const merchant = require("../../../src/database/models/merchant");
const { AcquirerFactory } = require('../payment/acquirers/AcquirerFactory.js');

exports.payout_order = async (reqId, order, merchant_info, mrt_details) => {
	try {
		var response;
		var acquirer_index = 0;
		const activeAcquirers = [];
		//console.log("Merchant Payout Acquirers:", merchant_info.payout_acquirers);
		merchant_info.payout_acquirers = merchant_info.payout_acquirers.sort((a, b) => {
			return Number(a.proprity) - Number(b.proprity);
		});
		const acquirers_info = await acquirers.findById(merchant_info.payout_acquirers[0].name, {
			type: 1,
			services: 1,
			name: 1,
			credential: 1,
		});
		const [acq, mode] = (acquirers_info.type || '').split('.');
		const formattedMode = (mode || '').toUpperCase();
		// finalie acq
		const intgrt = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		//console.log("intgrt:", intgrt);
		//console.log("acquirers_info", acquirers_info);
		await payout_order_model.updateOne({
			_id: order._id
		}, {
			acquirer_id: acquirers_info._id,
			acquirer_name: acquirers_info.name,
			acquirer_info: merchant_info.payout_acquirers[0].credential
		});
		let clone_order = JSON.parse(JSON.stringify(order))
		clone_order = {
			...clone_order,
			acquirer_id: acquirers_info._id,
			acquirer_name: acquirers_info.name,
			acquirer_info: merchant_info.payout_acquirers[0].credential
		}
		clone_order._id = new mongoose.Types.ObjectId(clone_order._id)
		var integration_resp = await intgrt.payoutTransaction(reqId, clone_order, merchant_info, mrt_details);
		//console.log("Integration Response:", integration_resp);
		response = integration_resp;

		return {
			response,
			acquirer_data: {
				acquirer_id: acquirers_info._id,
				acquirer_name: acquirers_info.name,
				acquirer_info: merchant_info.payout_acquirers[0].credential
			}
		};
	} catch (error) {
		console.error("Error in payout_order:", error);
		throw error;
	}
};

exports.payout_check_status = async (obj) => {
	const { reqId, order, merchant_info, mrt_details } = obj;
	const acquirerId = order.acquirer_id;

	try {
		// fetch acquirer and merchant in parallel (use lean() to reduce mongoose overhead)
		const acquirerPromise = acquirers.findById(acquirerId, { type: 1, services: 1, name: 1 }).lean();
		const merchantPromise = merchant_info ? Promise.resolve(merchant_info) : merchant.findById(order.merchant.id).lean();

		const [acquirers_info, merchant_details] = await Promise.all([acquirerPromise, merchantPromise]);

		if (!acquirers_info) throw new Error(`Acquirer not found: ${acquirerId}`);

		// avoid mutating original array; create sorted copy only if needed
		if (merchant_details && Array.isArray(merchant_details.payout_acquirers)) {
			merchant_details.acquirers = merchant_details.payout_acquirers.slice().sort((a, b) => a.proprity - b.proprity);
		}

		const [acq, mode] = (acquirers_info.type || '').split('.');
		const intgrt = AcquirerFactory.getClient((acq || '').toUpperCase(), (mode || '').toUpperCase());

		const response = await intgrt.payoutTransactionStatus(reqId, order, merchant_info, mrt_details);
		return response;
	} catch (err) {
		console.error("Error checking payout status for order:", order && order._id, err);
		throw err;
	}
};

