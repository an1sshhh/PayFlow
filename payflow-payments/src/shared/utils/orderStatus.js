const NodeCache = require('node-cache');

const config = require('../../config');
const refund_model = require('../../database/models/refundModel');
const whitelabel = require('../../database/models/whitelabel');

const myCache = new NodeCache();

module.exports.success = async (req, order) => {
	let ref_url = config.location;
	const wl = await whitelabel.findOne({ url: req.headers.host });
	if (wl) {
		ref_url = 'https://' + wl.url;
	}

	let status = {
		status: true,
		data: order._id,
		transaction_id: order.trans_id,
		message: 'Order created',
		status_code: 200,
		ref_link: ref_url + '/core/capture/' + order._id,
	};

	return status;
};

module.exports.seamlesssuccess = (seamless_order) => {
	let status = {
		status: true,
		transaction_id: seamless_order.form.ORDER_ID,
		message: 'Order created',
		status_code: 200,
		ref_link: config.location + '/core/online/capture/' + seamless_order._id,
	};
	return status;
};
module.exports.setStagingResponse = (object) => {
	const success = myCache.set('stagingresponse', object, 10000);
	return success;
};
module.exports.getStagingResponse = (key) => {
	let value = myCache.get(key);
	if (value == undefined) {
		return { status: false };
	} else {
		return { status: true, value };
	}
};

module.exports.statusCheck = async (order, status_order) => {
	let is_maskCard;

	if (order.payment_method_details && order.payment_method_details.type == 'CARD') {
		is_maskCard = await maskCard(order.payment_method_details);
	}

	// map refund object

	const refund_object = await refund_model.find({ trans_id: order.trans_id });

	let status = {
		amount: Number(order.amount) / 100,
		currency: order.curr_code,
		transactionId: order.trans_id,
		customer_details: {
			email: await maskEmail(order.customer_email),
			mobile: await maskPhone(order.customer_mobile.toString(), '*', '2'),
		},
		orderId: order.merchant_order_token,
		refund_items: refund_object,
		payment_details:
			order.payment_method_details && order.payment_method_details.type == 'CARD'
				? is_maskCard
				: order.payment_method_details,
		status: status_order ? status_order.abbreviation : '',
		message: order.supplier_message || (status_order ? status_order.message : ''),
	};
	return status;
};

module.exports.payOutStatusCheck = async (order, status_order, intgr_status) => {
	// console.log("Checking payout status for order:", order, "++++++++", status_order, "----------------", intgr_status);
	if (order.transfer_type && order.transfer_type.type == 'bank') {
		order.transfer_type.account_number = order.transfer_type.account_number
			.toString()
			.slice(-4)
			.padStart(order.transfer_type.account_number.length, '*');
		// order.transfer_type.ifsc_code = order.transfer_type.ifsc_code.slice(4).padEnd(order.transfer_type.ifsc_code.length, '*')
		// const beneficiary_name = order.transfer_type.beneficiary_name.split(" ")
		// order.transfer_type.beneficiary_name = `${beneficiary_name[0].slice(-1).padEnd(beneficiary_name[0].length, '*')} ${beneficiary_name[1] ? beneficiary_name[1].slice(-1).padStart(beneficiary_name[1].length, '*'):""}`
	}

	// console.log("Masked transfer_type for bank payout:", intgr_status);
	let status = {
		amount: Number(order.amount),
		currency: order.curr_code,
		trans_id: order.trans_id,
		purpose: order.purpose,
		reference_id: order.reference_id,
		payment_details: order.transfer_type,
		status: status_order ? status_order.abbreviation : order.status,
		message: status_order ? status_order.message : '',
		id: order.id,
		acqtxnid:
			intgr_status?.id || intgr_status?.orderId || order.acqtxnid || order.acquirer_transaction_id || '',
		fund_account_id: order.fund_account_id,
	};

	return {
		response: status
	};
};

async function maskEmail(email) {
	const [name, domain] = email.split('@');
	const { length: len } = name;
	const maskedName = name[0] + '***' + name[len - 1];
	const maskedEmail = maskedName + '@' + domain;
	return maskedEmail;
}

async function maskPhone(str, mask, n = 2) {
	return ('' + str).slice(0, -n).replace(/./g, mask) + ('' + str).slice(-n);
}

async function maskCard(order) {
	try {
		if (order.type == 'CARD') {
			order.card_details.card_number = order.card_details.card_number
				? await maskPhone(order.card_details.card_number.toString(), '*', '4')
				: '';
			delete order.card_details.exp_date;
			delete order.card_details.card_cvv;
			delete order.card_details.card_holder_name;
		}
		return order;
	} catch (e) {
		console.log('MaskCard Error:', e);
	}
}

//   module.exports.payout_success = (order) => {
//     let status = {
//         status: true,
//         data: order._id,
//         transaction_id: order.trans_id,
//         message: 'Order created',
//         status_code: 200,
//         ref_link: config.location + '/core/payout_capture/' + order._id
//     }
//     return status
// }
