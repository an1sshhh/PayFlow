const crypto = require('crypto');

const parser = require('ua-parser-js');

const config = require('../../config.js');
const Customers = require('../models/customer');
const Order = require('../models/order');
const OrderJourney = require('../models/orderJourney');
const StatusCodes = require('../models/statusCode');

const secretKey = 'myPassword';

async function encrypt(text) {
	const cipher = crypto.createCipher('aes192', secretKey);
	let encrypted = cipher.update(text, 'utf8', 'hex');
	encrypted += cipher.final('hex');
	return encrypted;
}

async function maskEmail(email) {
	const [name, domain] = email.split('@');
	const maskedName = `${name[0]}***${name[name.length - 1]}`;
	return `${maskedName}@${domain}`;
}

async function maskPhone(str, mask, n = 2) {
	const s = String(str);
	return s.slice(0, -n).replace(/./g, mask) + s.slice(-n);
}

async function encryptData(data) {
	try {
		data.mask_email = await maskEmail(data.customer_email);
		data.mask_mobile = await maskPhone(data.customer_mobile, '*', 2);

		if (config.isPii === 'Y') {
			data.customer_email = await encrypt(data.customer_email);
			data.customer_mobile = await encrypt(data.customer_mobile);
			data.is_pii = 'Y';
		} else {
			data.is_pii = 'N';
		}
		return data;
	} catch (e) {
		console.error('Error in encryptData:', e);
		throw e;
	}
}

async function saveCustomer(reqBody) {
	const cust = {
		email: reqBody.customer_email,
		phone: reqBody.customer_mobile,
		first_name: reqBody.customer_first_name,
		last_name: reqBody.customer_last_name,
		merchant: reqBody.merchant?.id,
	};

	try {
		await new Customers(cust).save();
	} catch (e) {
		console.error('Error in saveCustomer:', e);
		throw e;
	}
}

module.exports.create_order = async (req) => {
	try {
		const ua = req.headers?.['user-agent'] ? parser(req.headers['user-agent']) : undefined;
		const ip = req.socket?.remoteAddress;

		const encryptedPayload = await encryptData({ ...req.body });
		const order = await new Order(encryptedPayload).save();

		saveCustomer(req.body);

		await new OrderJourney({
			orderid: order._id,
			title: 'Order Created',
			useragent: ua,
			ipaddress: ip,
		}).save();

		return order;
	} catch (err) {
		console.error('create_order error:', err);
		throw err;
	}
};

module.exports.checkTxnStatus = async ({ orderId }) => {
	// merchant_order_token: orderId
	return Order.findOne({ merchant_order_token: orderId });
};

module.exports.checkTxnStatusByParentId = async ({ _id }) => {
	return Order.findOne({ parent_token: _id }).sort({ _id: -1 }).limit(1);
};

module.exports.checkMessage = async ({ status }) => {
	return StatusCodes.findOne({ abbreviation: status });
};
