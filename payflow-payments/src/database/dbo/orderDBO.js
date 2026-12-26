const crypto = require('crypto');

let parser = require('ua-parser-js');

const config = require('../../config');
let secrateKey = require('../../shared/utils/keystore').decrypt(config.encrypt_password);
const customers = require('../models/customer');
const customerCard = require('../models/customerCard');
const order_model = require('../models/order');
const order_journey = require('../models/orderJourney');
const payout_order_model = require('../models/payoutOrderModel');
const recurringOrder = require('../models/recurringOrder');
const seamless_order = require('../models/seamlessOrder');
const status_codes = require('../models/statusCode');

module.exports.create_order = async (req) => {
	let ua;
	let ip;
	ua = req.headers?.['user-agent'] ? parser(req.headers['user-agent']) : undefined; // Get User agents to identify bot attack
	ip = req.socket?.remoteAddress;

	//encrypt and mask the user details before saving in db
	let encrypt_data = await encryptData(req.body);
	let order = await new order_model(encrypt_data).save(); //Save Order in database
	saveCustomer(req); //Save customer in database
	await new order_journey({
		orderid: order._id,
		title: 'Order Created',
		useragent: ua,
		ipaddress: ip,
	}).save(); //Save customer journy in databse

	return order;
};

module.exports.saveJourny = async (orderid, title, req) => {
	let ua;
	let ip;
	ua = req.headers?.['user-agent'] ? parser(req.headers['user-agent']) : undefined; // Get User agents to identify bot attack
	ip = req.socket?.remoteAddress;
	await new order_journey({
		orderid: orderid,
		title: title,
		useragent: ua,
		ipaddress: ip,
	}).save(); //Save customer journy in databse
	return true;
};

async function saveCustomer(req) {
	let cust = {
		email: req.body.customer_email,
		phone: req.body.customer_mobile,
		first_name: req.body.customer_first_name,
		last_name: req.body.customer_last_name,
		merchant: req.body.merchant.id,
	};
	try {
		await new customers(cust).save();
	} catch (e) {
		console.log(req.body.customer_email + ' is existing User');
	}
}

module.exports.save_seamless_order = async (req) => {
	let seamless_order_resp = await new seamless_order(req).save(); //Save Seamless Order in database
	return seamless_order_resp;
};
module.exports.check_seamless_order = async (order_id, retry_falg) => {
	let seamless_order_resp = await seamless_order.findOne({
		order_id: order_id,
		retry: retry_falg,
	});
	return seamless_order_resp;
};

module.exports.checkTxnStatus = async (req, res) => {
	if (!req.body.identifier) {
		return res.status(400).json({ error: "'identifier' parameter is required" });
	}

	const is_data = await isValidId(req.body.identifier);
	const order = await order_model.findOne({
		$or: [
			is_data
				? {
					_id: req.body.identifier,
				}
				: {
					trans_id: req.body.identifier,
				},
			{
				merchant_order_token: req.body.identifier,
			},
		],
	});

	return order;
};

module.exports.checkMessage = async (req) => {
	try {
		// Only fetch the payout FAIL status record.
		const msg_order = await status_codes.findOne({
			category: "payout",
			abbreviation: req.status
		});

		return msg_order || {};
	} catch (err) {
		console.log('Error in checkMessage:', err);
		return {};
	}
};

async function isValidId(data) {
	const checkForHexRegExp = /^(?=[a-f\d]{24}$)(\d+[a-f]|[a-f]+\d)/i;
	let is_data = checkForHexRegExp.test(data);
	return is_data;
}

module.exports.create_payout_order = async (req) => {
	let ua;
	let ip;
	ua = req.headers?.['user-agent'] ? parser(req.headers['user-agent']) : undefined; // Get User agents to identify bot attack

	ip = req.socket?.remoteAddress;

	let order = await new payout_order_model(req.body).save(); //Save Order in database
	saveCustomer(req); //Save customer in database
	await new order_journey({
		orderid: order._id,
		title: 'Order Created',
		useragent: ua,
		ipaddress: ip,
	}).save(); //Save customer journy in databse
	return order;
};
module.exports.checkTxnStatusByParentId = async (req) => {
	const order = await order_model
		.findOne({
			parent_token: req._id,
		})
		.sort({
			_id: -1,
		})
		.limit(1);

	return order;
};

module.exports.updateCustomer = async function (req) {
	try {
		await customers.updateOne(
			{
				email: req.email,
				phone: req.mobile,
				merchant: req.merchant_id,
			},
			{
				card_token: req.card_token,
				card_reference_token: req.card_reference_token,
			}
		);
	} catch (err) {
		console.log('----error in update customer :', err);
	}
};

module.exports.insert_card = async function (order, customer, merchant_info, integration_response) {
	try {
		let cardreq = {
			customer_id: customer._id,
			card_no: maskCreditCardNumber(order.payment_method_details.card_details.card_number),
			expiry_year: encrypt(JSON.stringify(order.payment_method_details.card_details.exp_date.split('/')[1])),
			expiry_month: encrypt(JSON.stringify(order.payment_method_details.card_details.exp_date.split('/')[0])),
			card_type: getCardType(order.payment_method_details.card_details.card_number),
			name_on_card: encrypt(JSON.stringify(order.payment_method_details.card_details.card_holder_name)),
			checksum: crypto
				.createHash('sha256')
				.update(
					customer._id +
					'_' +
					order.payment_method_details.card_details.card_number +
					'_' +
					order.payment_method_details.card_details.exp_date.split('/')[1] +
					'_' +
					order.payment_method_details.card_details.exp_date.split('/')[0] +
					'_' +
					merchant_info._id
				)
				.digest('base64'),
			merchant_id: merchant_info._id,
			// card_token: ...,
			// customer_token: ...,
		};
		await new customerCard(cardreq).save();
		return {
			status: true,
			customer_id: customer._id,
		};
	} catch (e) {
		return {
			status: false,
			customer_id: customer._id,
		};
	}
};
module.exports.insert_recurring_order = async function (order, customer, card_checksum) {
	try {
		let recurring_order = {
			customer_id: customer._id,
			recurring_amount: Number(order.amount).toFixed(2),
			recurring_currency: order.curr_code.toUpperCase(),
			card_id: card_checksum.checksum,
			status: true,
		};
		await new recurringOrder(recurring_order).save();
	} catch (e) {
		console.log('Error in inserting recurring order :', e);
	}
};

function getCardType(number) {
	// visa
	let re = /^4/;
	if (number.match(re) != null) return 'Visa';

	if (number.match('^5') != null) return 'Mastercard';

	// Mastercard
	// Updated for Mastercard 2017 BINs expansion
	if (/^(5[1-5]\d{14}|2(22[1-9]\d{12}|2[3-9]\d{13}|[3-6]\d{14}|7[0-1]\d{13}|720\d{12}))$/.test(number)) //NOSONAR
		return 'Mastercard';

	// AMEX
	re = /^3[47]/;
	if (number.match(re) != null) return 'AMEX';

	// Discover
	re = /^(6011|622(12[6-9]|1[3-9]\d|[2-8]\d{2}|9[0-1]\d|92[0-5]|64[4-9])|65)/;
	if (number.match(re) != null) return 'Discover';

	// Diners
	re = /^36/;
	if (number.match(re) != null) return 'Diners';

	// Diners - Carte Blanche
	re = /^30[0-5]/;
	if (number.match(re) != null) return 'Diners - Carte Blanche';

	re = /^38/;
	if (number.match(re) != null) return 'Diners - Club';

	// JCB
	re = /^35(2[89]|[3-8]\d)/;
	if (number.match(re) != null) return 'JCB';

	// Visa Electron
	re = /^4(?:026|17500|508|844|91[37])/;
	if (number.match(re) != null) return 'Visa Electron';

	if (/^5[1-5]/.test(number)) {
		return 'Mastercard';
	}
	if (/^(?:3(?:0[0-5]|\d{2})\d{11})$/.test(number)) {
		return 'Diners - Carte Blanche';
	}
	return 'Visa';
}

async function encryptData(req) {
	try {
		req.mask_email = await maskEmail(req.customer_email);
		req.mask_mobile = await maskPhone(req.customer_mobile, '*', '2');
		req.customer_email = config.is_pii && config.is_pii == 'Y' ? await encrypt(req.customer_email) : req.customer_email;
		req.customer_mobile =
			config.is_pii && config.is_pii == 'Y' ? await encrypt(req.customer_mobile) : req.customer_mobile;
		req.is_pii = config.is_pii && config.is_pii == 'Y' ? 'Y' : 'N';
		return req;
	} catch (e) {
		console.log('Error in encryptData: ', e);
	}
}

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

async function encrypt(text) {
	const encryptalgo = crypto.createCipher('aes192', secrateKey);
	let encrypted = encryptalgo.update(text, 'utf8', 'hex');
	encrypted += encryptalgo.final('hex');
	return encrypted;
}

module.exports.validateCoupon = async function (coupndata, order) {
	const order_coupon_data = await order_model.find(
		{ coupon_code: coupndata.code },
		{ charge_amount: 1, status: 1, amount: 1 }
	);
	let utilize_count = 0;
	if (order_coupon_data) {
		order_coupon_data.forEach((data) => {
			if (data.status == 'CAPTURED') {
				utilize_count++;
			}
		});

	}
	if (coupndata.amount_threshold < order.amount / 100) {
		if (utilize_count < coupndata.count_threshold) {
			return { status: true };
		} else {
			return ({ status: false }, { mg: 'exceeds coupon utilize count' });
		}
	} else {
		return ({ status: false }, { mg: 'amount of coupon exceeds' });
	}
};

function maskCreditCardNumber(cardNumber) {
	// Number of digits to show at the start and end
	const visibleDigits = 4;
	// Calculate the number of digits to hide
	const hiddenDigits = cardNumber.length - visibleDigits * 2;
	// Create the masked card number
	const maskedNumber =
		cardNumber.substr(0, visibleDigits) +
		'*'.repeat(hiddenDigits) +
		cardNumber.substr(cardNumber.length - visibleDigits);

	return maskedNumber;
}
