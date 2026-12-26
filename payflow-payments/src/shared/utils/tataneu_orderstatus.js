const config = require('../../config.js');

module.exports.success = (order) => {
	let status = {
		status: true,
		data: order._id,
		transaction_id: order.trans_id,
		message: 'Order created',
		status_code: 200,
		ref_link: config.location + '/api_new/payment/tataneu_capture/' + order._id,
	};
	return status;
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
			order.card_details.card_number = await maskPhone(order.card_details.card_number.toString(), '*', '4');
			delete order.card_details.exp_date;
			delete order.card_details.card_cvv;
			delete order.card_details.card_holder_name;
		}
		return order;
	} catch (e) {
		console.log('MaskCard Error:', e);
	}
}

module.exports.statusCheck = async (order, status_order) => {
	let is_maskCard;

	if (order.payment_method_details && order.payment_method_details.type == 'CARD') {
		is_maskCard = await maskCard(order.payment_method_details);
	}

	let status = {
		amount: Number(order.amount) / 100,
		currency: order.curr_code,
		transactionId: order.trans_id,
		customer_details: {
			email: await maskEmail(order.customer_email),
			mobile: await maskPhone(order.customer_mobile.toString(), '*', '2'),
		},
		orderId: order.merchant_order_token,
		payment_details:
			order.payment_method_details && order.payment_method_details.type == 'CARD'
				? is_maskCard
				: order.payment_method_details,
		status: status_order ? status_order.abbreviation : '',
		message: order.supplier_message || (status_order ? status_order.message : ''),
	};
	return status;
};
