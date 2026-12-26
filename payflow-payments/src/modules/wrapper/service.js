const crypto = require('crypto');

const axios = require('axios');

const config = require('../../config');
const merchantModel = require('../../database/models/merchant');
const orderModel = require('../../database/models/order');

const NoRecordsFound = {
	status: null,
	responseCode: '300',
	approvedAmount: null,
	transactionId: null,
	message: 'Transaction not Found',
	moptype: null,
	cardmask: null,
	acqId: null,
	txnType: null,
	currency: null,
	pgRefNum: null,
	paymentType: null,
	appId: null,
	orderId: null,
	orginTxnId: null,
	custEmail: null,
	custPhone: null,
	dateTime: null,
};

const statusCodes = {
	CAPTURED: { statuscode: '000', message: 'SUCCESS' },
	FAIL: { statuscode: '007', message: 'Failed' },
	DECLINED: { statuscode: '007', message: 'Failed' },
	TIMEOUT: { statuscode: '007', message: 'Failed' },
	REJECT: { statuscode: '007', message: 'Failed' },
	DUPLICATE: { statuscode: '007', message: 'Failed' },
	CANCEL: { statuscode: '007', message: 'Failed' },
	INVALID: { statuscode: '007', message: 'Failed' },
	INPROGRESS: { statuscode: '006', message: 'Transaction Processing' },
	PENDING: { statuscode: '006', message: 'Transaction Processing' },
};

const walletCodes = {
	101: { mop: 'PAYTM', name: 'PayTM' },
	GPAY: { mop: 'GPAY', name: 'Google Pay' },
	115: { mop: 'PHONEPE', name: 'Phone Pe' },
	113: { mop: 'FREECHARGE', name: 'FreeCharge' },
	106: { mop: 'JIOMONEY', name: 'Reliance Jio Money' },
	107: { mop: 'OLAMONEY', name: 'Ola Money' },
};

const bankCodes = {
	1005: { code: 'AXIS', name: 'Axis Bank' },
	1009: { code: 'BOI', name: 'Bank of India' },
	1064: { code: 'BOM', name: 'Bank of Maharashtra' },
	1025: { code: 'CANARA', name: 'Canara Bank' },
	1063: { code: 'COI', name: 'Central Bank of India' },
	1004: { code: 'HDFC', name: 'HDFC Bank' },
	1013: { code: 'ICICI', name: 'ICICI Bank' },
	1069: { code: 'INDIANBANK', name: 'Indian Bank' },
	1054: { code: 'INDUSIND', name: 'IndusInd Bank' },
	1041: { code: 'JNKBANK', name: 'Jammu And Kashmir Bank' },
	1032: { code: 'KARNATAKABANK', name: 'Karnataka Bank' },
	1012: { code: 'KOTAK', name: 'Kotak Mahindra Bank' },
	1030: { code: 'SBI', name: 'SBI Bank' },
	1038: { code: 'UBOI', name: 'Union Bank of India' },
	1001: { code: 'YESBANK', name: 'Yes Bank' },
	1103: { code: 'UCO', name: 'UCO Bank' },
	1096: { code: 'PNB', name: 'Punjab National Bank' },
	1093: { code: 'BOB', name: 'Bank of Baroda' },
};

const paymentMethodType = {
	UPI: { type: 'UPI' },
	NETBANKING: { type: 'NB' },
	WL: { type: 'WL' },
	card: { type: 'card' },
};

async function processIntent(body, req, res) {
	if (!body.APP_ID) return { status: false, message: 'Invalid Credentials' };

	const merchPasswordResp = await getMerchantPassword(body.APP_ID);
	if (!merchPasswordResp.status) return { status: false, message: 'Invalid Credentials' };

	body.merch_password = merchPasswordResp.password;

	const intentReq = buildIntentRequest(body);

	const options = {
		method: 'POST',
		url: `http://localhost:${config.port}/api/payment/intents`,
		headers: {
			mid: body.APP_ID,
			password: body.merch_password,
			'Content-Type': 'application/json',
		},
		data: intentReq,
	};

	console.orderlog(
		body.ORDER_ID,
		`Grezpay-Wrapper: Intent Request Creation ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`,
		options
	);

	const intentResp = await doRequest(options);
	if (!intentResp) return { status: false };

	console.orderlog(
		body.ORDER_ID,
		`Grezpay-Wrapper: Intent Response ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`,
		intentResp
	);

	if (intentResp.status && intentResp.ref_link) {
		const captureResp = await capturePayment(body, intentResp.data, req, res);
		return captureResp;
	}

	return intentResp;
}

async function capturePayment(reqBody, orderId, req, res) {
	const data = buildCapturePayload(reqBody, orderId);

	const options = {
		method: 'POST',
		url: `http://localhost:${config.port}/api/payment/capture`,
		headers: {
			mid: reqBody.APP_ID,
			password: reqBody.merch_password,
			'Content-Type': 'application/json',
		},
		data: data,
	};

	console.orderlog(
		reqBody.ORDER_ID,
		`Grezpay-Wrapper: Payment Capture Request ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`,
		options
	);

	const captureResp = await doRequest(options);
	console.orderlog(
		reqBody.ORDER_ID,
		`Grezpay-Wrapper: Payment Capture Response ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`,
		captureResp
	);

	if (!captureResp?.status) return { status: false, ...captureResp };
	return { status: true, redirect: captureResp.payment_link };
}

async function statusCheck(query) {
	if (!query.APP_ID) return { status: false, message: 'Invalid Credentials' };

	const merch = await getMerchantPassword(query.APP_ID);
	if (!merch.status) return { status: false, message: 'Invalid Credentials' };

	if (!query.ORDER_ID) return { status: false, message: 'Invalid Order Id' };

	const orderResp = await getOrderData(query.ORDER_ID);
	if (!orderResp.status) return NoRecordsFound;

	return formatOrderData(orderResp, query.APP_ID);
}

// ---------- Helpers ----------

function generateHash(reqData, merchPassword) {
	const { PAYMENT_TYPE } = reqData;
	const base = {
		AMOUNT: Number(reqData.AMOUNT),
		APP_ID: reqData.APP_ID,
		CURRENCY_CODE: reqData.CURRENCY_CODE,
		CUST_EMAIL: reqData.CUST_EMAIL,
		CUST_NAME: reqData.CUST_NAME,
		CUST_PHONE: reqData.CUST_PHONE,
		MOP_TYPE: reqData.MOP_TYPE,
		ORDER_ID: reqData.ORDER_ID,
		PAYMENT_TYPE: reqData.PAYMENT_TYPE,
		RETURN_URL: reqData.RETURN_URL,
		TXNTYPE: reqData.TXNTYPE,
	};

	let data = base;
	if (PAYMENT_TYPE === 'UP') data.UPI = reqData.UPI;

	let keys;
	if (PAYMENT_TYPE === 'UP') {
		keys = [
			'AMOUNT',
			'APP_ID',
			'CURRENCY_CODE',
			'CUST_EMAIL',
			'CUST_NAME',
			'CUST_PHONE',
			'MOP_TYPE',
			'ORDER_ID',
			'PAYMENT_TYPE',
			'RETURN_URL',
			'TXNTYPE',
			'UPI',
		];
	} else if (PAYMENT_TYPE === 'WL' || PAYMENT_TYPE === 'NB') {
		keys = [
			'AMOUNT',
			'APP_ID',
			'CURRENCY_CODE',
			'CUST_EMAIL',
			'CUST_NAME',
			'CUST_PHONE',
			'MOP_TYPE',
			'ORDER_ID',
			'PAYMENT_TYPE',
			'RETURN_URL',
			'TXNTYPE',
		];
	} else {
		return '';
	}

	const preHashString = keys.map((k) => `${k}=${data[k]}`).join('~');
	return crypto
		.createHash('sha256')
		.update(preHashString + merchPassword)
		.digest('hex')
		.toUpperCase();
}

function buildIntentRequest(b) {
	return {
		curr_code: 'INR',
		amount: b.AMOUNT,
		desc: 'Ecommerce',
		merchant_order_token: b.ORDER_ID,
		customer_email: b.CUST_EMAIL,
		customer_mobile: b.CUST_PHONE,
		customer_first_name: b.CUST_NAME.split(' ')[0],
		customer_last_name: b.CUST_NAME.split(' ')[1] || '',
		ord_title: 'deposit',
		ord_image: '',
		success_url: b.RETURN_URL,
		fail_url: b.RETURN_URL,
		pg_cancel_url: b.RETURN_URL,
		api_key: '69a627e093c511eca2e27918f3e766f3',
	};
}

function buildCapturePayload(reqData, orderId) {
	const payload = {
		coupon_code: '',
		save_method: false,
		authorization_id: '',
		billing_details: {
			address: { city: '', country: '', line1: '', line2: '', postal_code: '', state: '' },
			email: reqData.CUST_EMAIL,
			name: reqData.CUST_NAME,
			phone: reqData.CUST_PHONE,
		},
		payment_token: orderId,
	};

	if (reqData.PAYMENT_TYPE === 'UP') {
		payload.payment_method_details = { type: 'UPI', upi: { vpa: reqData.UPI } };
	} else if (reqData.PAYMENT_TYPE === 'WL') {
		payload.payment_method_details = { type: 'WL', provider: walletCodes[reqData.MOP_TYPE]?.mop };
	} else if (reqData.PAYMENT_TYPE === 'NB') {
		payload.payment_method_details = { type: 'NETBANKING', bank_code: bankCodes[reqData.MOP_TYPE]?.code };
	}
	return payload;
}

async function getMerchantPassword(appId) {
	if (!appId) return { status: false };
	const merch = await merchantModel.findOne({ mid: appId }, 'password');
	if (!merch) return { status: false };
	return { status: true, password: merch.password };
}

async function getOrderData(orderToken) {
	if (!orderToken) return { status: false };
	const order = await orderModel.findOne({ merchant_order_token: orderToken }, {});
	if (!order) return { status: false };
	return { status: true, data: order };
}

function formatOrderData(orderResp, appId) {
	const s = orderResp.data;
	return {
		status: s.status,
		responseCode: statusCodes[s.status]?.statuscode || '300',
		approvedAmount: Number(s.amount) / 100,
		transactionId: s.trans_id,
		message: statusCodes[s.status]?.message || 'Unknown',
		moptype: '',
		cardmask: '',
		acqId: '',
		txnType: '',
		currency: s.curr_code,
		pgRefNum: '',
		paymentType: s.payment_method_details ? paymentMethodType[s.payment_method_details.type]?.type || 'NA' : 'NA',
		appId,
		orderId: s.merchant_order_token,
		orginTxnId: '',
		custEmail: s.customer_email,
		custPhone: s.customer_mobile,
		dateTime: s.createdAt,
	};
}

function doRequest(options) {
	return new Promise((resolve) => {
		axios(options)
			.then((response) => {
				resolve(response.data);
			})
			.catch((error) => {
				resolve(null);
			});
	});
}

module.exports = {
	processIntent,
	statusCheck,
};
