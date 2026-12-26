const crypto = require('crypto');

const { FiuuNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

// Mock Order model (DB writes)
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

// Mock config used by index.js (appUrl)
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));

// Mock logged axios (gate-query + refund calls)
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));

// Mock shared utils (refund amount conversion)
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

const md5 = (input) => crypto.createHash('md5').update(input).digest('hex');

/** Recompute Fiuu's double-MD5 response skey exactly like the client. */
function buildSkey(cb, secretKey) {
	const key0 = md5(`${cb.tranID}${cb.orderid}${cb.status}${cb.domain}${cb.amount}${cb.currency}`);
	return md5(`${cb.paydate}${cb.domain}${key0}${cb.appcode}${secretKey}`);
}

describe('FiuuNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FIUU-NSL';

	const credential = {
		MERCHANT_ID: 'FIUUMID',
		VERIFY_KEY: 'vkey123',
		SECRET_KEY: 'skey456',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'MYR',
		amount: 123.4,
		desc: 'Test order',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '60123456789',
		callbackdata: {},
	};

	const baseCallback = {
		tranID: 'FTRAN-1',
		orderid: order.trans_id,
		status: '00',
		domain: credential.MERCHANT_ID,
		amount: '123.40',
		currency: 'MYR',
		paydate: '2026-07-08 10:00:00',
		appcode: 'APP123',
	};

	beforeEach(() => {
		client = new FiuuNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns a post_form render to the hosted page with a valid vcode and saves temp_order_id', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.method).toBe('POST');
			expect(res.render_data.action_url).toBe(`https://pay.fiuu.com/RMS/pay/${credential.MERCHANT_ID}/`);

			const fields = res.render_data.form_fields;
			expect(fields.amount).toBe('123.40');
			expect(fields.orderid).toBe(order.trans_id);
			expect(fields.currency).toBe('MYR');
			expect(fields.bill_name).toBe('John Doe');
			expect(fields.bill_email).toBe(order.customer_email);
			expect(fields.returnurl).toBe(`https://merchant.example.com/core/payment/response/${order._id}`);
			expect(fields.callbackurl).toBe('https://merchant.example.com/core/acquirer_webhook/fiuu');
			expect(fields.cancelurl).toBe(fields.returnurl);

			// Recompute the vcode independently: MD5(amount + merchantID + orderid + verifyKey)
			const expectedVcode = md5(`123.40${credential.MERCHANT_ID}${order.trans_id}${credential.VERIFY_KEY}`);
			expect(fields.vcode).toBe(expectedVcode);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: order.trans_id });
		});

		it('fails with configuration error if required creds are missing and persists OUR_END failure_reason', async () => {
			const badCreds = { MERCHANT_ID: '', VERIFY_KEY: '', SECRET_KEY: '' };
			const res = await client.createOrder(reqId, order, null, badCreds);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Fiuu configuration error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						message: 'Missing required Fiuu credentials',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('does not break the failure response if the failure_reason DB write throws', async () => {
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', VERIFY_KEY: '' });
			expect(res.success).toBe(false);
			expect(res.render_data.errormsg).toMatch(/Fiuu configuration error/i);
		});
	});

	describe('statusCheck (callback verification)', () => {
		it('accepts a valid skey for status 00, updates acquirer_transaction_id and emits no failure fields', async () => {
			const cb = { ...baseCallback, status: '00' };
			cb.skey = buildSkey(cb, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: cb };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: cb.tranID });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.payment_ref).toBe(cb.orderid);
			expect(res.data.payment_id).toBe(cb.tranID);
			expect(res.data.raw_response).toBeDefined();
			// Success must never emit failure classification fields.
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('classifies status 11 as ACQUIRER with the acquirer error details', async () => {
			const cb = { ...baseCallback, status: '11', error_code: '05', error_desc: 'Do not honour' };
			cb.skey = buildSkey(cb, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: cb };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('11');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a customer cancellation as USER', async () => {
			const cb = { ...baseCallback, status: '11', error_desc: 'Transaction cancelled by customer' };
			cb.skey = buildSkey(cb, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: cb };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('detects 3DS/authentication failure and sets failure_step 3DS', async () => {
			const cb = { ...baseCallback, status: '11', error_desc: '3D Secure authentication failed' };
			cb.skey = buildSkey(cb, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: cb };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('returns TAMPERED with OUR_END failure fields on skey mismatch', async () => {
			const cb = { ...baseCallback, status: '00', skey: 'deadbeef'.repeat(4) };
			const ord = { ...order, callbackdata: cb };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('TAMPERED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('SKEY_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			// A tampered response must never update the order transaction id.
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('treats status 22 (pending) as non-success without failure fields', async () => {
			const cb = { ...baseCallback, status: '22' };
			cb.skey = buildSkey(cb, credential.SECRET_KEY);
			const ord = { ...order, callbackdata: cb };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('22');
			expect(res.data.failure_source).toBeUndefined();
		});
	});

	describe('statusCheck (gate-query fallback)', () => {
		it('queries the gate-query API with a signed skey when no callback data is present', async () => {
			axios.post.mockResolvedValueOnce({ data: { StatCode: '00', TranID: 'FTRAN-9' } });
			const ord = { ...order, callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.post).toHaveBeenCalledTimes(1);
			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://pay.fiuu.com/RMS/API/gate-query/index.php');
			expect(body.get('txID')).toBe(order.trans_id);
			expect(body.get('domain')).toBe(credential.MERCHANT_ID);
			expect(body.get('amount')).toBe('123.40');
			expect(body.get('skey')).toBe(md5(`${order.trans_id}${credential.MERCHANT_ID}${credential.VERIFY_KEY}123.40`));

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.payment_id).toBe('FTRAN-9');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'FTRAN-9' });
		});

		it('classifies a gate-query failure status as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { StatCode: '11', ErrorDesc: 'Card declined' } });
			const ord = { ...order, callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('11');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Card declined');
		});

		it('catches gate-query errors and returns ERROR with OUR_END failure fields', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));
			const ord = { ...order, callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
		});
	});

	describe('webhook', () => {
		it('verifies the skey-signed notification through the statusCheck path', async () => {
			const cb = { ...baseCallback, status: '00' };
			cb.skey = buildSkey(cb, credential.SECRET_KEY);

			const res = await client.webhook(reqId, cb, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.payment_ref).toBe(cb.orderid);
		});

		it('rejects a tampered notification', async () => {
			const cb = { ...baseCallback, status: '00', skey: 'bad' };
			const res = await client.webhook(reqId, cb, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('TAMPERED');
			expect(res.data.failure_code).toBe('SKEY_MISMATCH');
		});
	});

	describe('refund', () => {
		it('posts a signed refund request and reports acceptance', async () => {
			axios.post.mockResolvedValueOnce({ data: { Status: '00', RefundID: 'RFD-1' } });
			const ord = { ...order, acquirer_transaction_id: 'FTRAN-1' };

			const res = await client.refund(reqId, ord, credential, 50);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('00');
			expect(res.refundid).toBe('RFD-1');

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://pay.fiuu.com/RMS/API/refundAPI/index.php');
			expect(body.get('MerchantID')).toBe(credential.MERCHANT_ID);
			expect(body.get('TxnID')).toBe('FTRAN-1');
			expect(body.get('Amount')).toBe('50.00');
			// Signature = MD5(RefundType + MerchantID + RefID + TxnID + Amount + SECRET_KEY)
			const refId = body.get('RefID');
			expect(body.get('Signature')).toBe(md5(`P${credential.MERCHANT_ID}${refId}FTRAN-150.00${credential.SECRET_KEY}`));
		});

		it('fails without an acquirer transaction id', async () => {
			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('MISSING_TXN_ID');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns a normalized failure when the refund API errors', async () => {
			axios.post.mockRejectedValueOnce({ response: { status: 400, data: { error_desc: 'Invalid signature' } } });
			const ord = { ...order, acquirer_transaction_id: 'FTRAN-1' };

			const res = await client.refund(reqId, ord, credential, 50);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Invalid signature');
			expect(res.error_code).toBe(400);
		});
	});
});
