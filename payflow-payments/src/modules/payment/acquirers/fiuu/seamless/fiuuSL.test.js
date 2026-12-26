const crypto = require('crypto');

const { FiuuSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

// Mock Order model (DB writes)
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

// Mock config used by index.js (appUrl)
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));

// Mock logged axios (Direct API + gate-query + refund calls)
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

describe('FiuuSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FIUU-SL';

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
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
			},
		},
	};

	beforeEach(() => {
		client = new FiuuSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods without calling Fiuu', async () => {
			const ord = { ...order, payment_method_details: { type: 'UPI' } };
			const res = await client.createOrder(reqId, ord, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toMatch(/CARD only/i);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('fails with configuration error and persists OUR_END failure_reason when creds are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', VERIFY_KEY: '' });

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/Fiuu configuration error/i);
			expect(axios.post).not.toHaveBeenCalled();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('posts the card to the Direct API with a valid Signature and YYYYMM expiry, then succeeds on StatCode 00', async () => {
			axios.post.mockResolvedValueOnce({ data: { StatCode: '00', TxnID: 'FTRAN-1' } });

			const res = await client.createOrder(reqId, order, null, credential);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://pay.fiuu.com/RMS/API/Direct/1.4.0/index.php');
			expect(body.get('merchantID')).toBe(credential.MERCHANT_ID);
			expect(body.get('RefNo')).toBe(order.trans_id);
			expect(body.get('Amount')).toBe('123.40');
			expect(body.get('Currency')).toBe('MYR');
			expect(body.get('ChannelType')).toBe('CREDIT');
			expect(body.get('CardNo')).toBe(order.payment_method_details.card_details.card_number);
			expect(body.get('CardExp')).toBe('203012'); // 'MM/YY' 12/30 -> 'YYYYMM'
			expect(body.get('CardCvv2')).toBe('123');
			// Signature = MD5(Amount + merchantID + RefNo + VERIFY_KEY)
			expect(body.get('Signature')).toBe(
				md5(`123.40${credential.MERCHANT_ID}${order.trans_id}${credential.VERIFY_KEY}`)
			);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ temp_order_id: order.trans_id, acquirer_transaction_id: 'FTRAN-1' }
			);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe(`https://merchant.example.com/core/payment/response/${order._id}`);
		});

		it('redirects the customer when Fiuu returns a 3DS/ACS URL', async () => {
			axios.post.mockResolvedValueOnce({
				data: { StatCode: '22', TxnID: 'FTRAN-2', tds2URL: 'https://acs.fiuu.example/3ds' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://acs.fiuu.example/3ds');
		});

		it('persists an ACQUIRER failure_reason and renders an error on a synchronous decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: { StatCode: '11', TxnID: 'FTRAN-3', ErrorCode: '05', ErrorDesc: 'Do not honour' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toBe('Do not honour');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '05',
						message: 'Do not honour',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies an authentication-related decline with failure_step 3DS', async () => {
			axios.post.mockResolvedValueOnce({
				data: { StatCode: '11', ErrorDesc: '3DS authentication failed at ACS' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						step: '3DS',
					}),
				}
			);
		});

		it('classifies a thrown Fiuu error body as ACQUIRER and other exceptions as OUR_END', async () => {
			axios.post.mockRejectedValueOnce({
				response: { status: 400, data: { StatCode: '11', ErrorCode: '51', ErrorDesc: 'Insufficient funds' } },
			});
			let res = await client.createOrder(reqId, order, null, credential);
			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '51',
						message: 'Insufficient funds',
					}),
				}
			);

			jest.clearAllMocks();
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));
			res = await client.createOrder(reqId, order, null, credential);
			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'socket hang up',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('queries the gate-query API and returns the normalized status on success', async () => {
			axios.post.mockResolvedValueOnce({ data: { StatCode: '00', TranID: 'FTRAN-9' } });
			const ord = { ...order, temp_order_id: order.trans_id };

			const res = await client.statusCheck(reqId, ord, credential);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://pay.fiuu.com/RMS/API/gate-query/index.php');
			expect(body.get('txID')).toBe(order.trans_id);
			expect(body.get('skey')).toBe(md5(`${order.trans_id}${credential.MERCHANT_ID}${credential.VERIFY_KEY}123.40`));

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.payment_ref).toBe(order.trans_id);
			expect(res.data.payment_id).toBe('FTRAN-9');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a failed status as ACQUIRER with step AUTHORIZATION', async () => {
			axios.post.mockResolvedValueOnce({ data: { StatCode: '11', ErrorDesc: 'Card declined' } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('11');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Card declined');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure fields when the gate-query call fails', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
		});
	});

	describe('webhook', () => {
		const baseNotification = {
			tranID: 'FTRAN-1',
			orderid: order.trans_id,
			status: '00',
			domain: credential.MERCHANT_ID,
			amount: '123.40',
			currency: 'MYR',
			paydate: '2026-07-08 10:00:00',
			appcode: 'APP123',
		};

		it('accepts a valid skey-signed notification without failure fields', async () => {
			const data = { ...baseNotification };
			data.skey = buildSkey(data, credential.SECRET_KEY);

			const res = await client.webhook(data, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('00');
			expect(res.data.payment_id).toBe(data.tranID);
			expect(res.data.payment_ref).toBe(data.orderid);
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a failed notification as ACQUIRER at step WEBHOOK', async () => {
			const data = { ...baseNotification, status: '11', error_desc: 'Do not honour' };
			data.skey = buildSkey(data, credential.SECRET_KEY);

			const res = await client.webhook(data, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('11');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a tampered notification with OUR_END SKEY_MISMATCH', async () => {
			const data = { ...baseNotification, skey: 'bad' };

			const res = await client.webhook(data, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('TAMPERED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('SKEY_MISMATCH');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});

	describe('refund', () => {
		it('converts the amount, posts a signed refund request and reports acceptance', async () => {
			axios.post.mockResolvedValueOnce({ data: { Status: '00', RefundID: 'RFD-1' } });
			const ord = { ...order, acquirer_transaction_id: 'FTRAN-1' };

			const res = await client.refund(reqId, ord, credential, 50);

			expect(convertRefundAmount).toHaveBeenCalledWith(50, 'FIUU', 'SL');
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('00');
			expect(res.refundid).toBe('RFD-1');

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://pay.fiuu.com/RMS/API/refundAPI/index.php');
			expect(body.get('TxnID')).toBe('FTRAN-1');
			expect(body.get('Amount')).toBe('50.00');
			const refId = body.get('RefID');
			expect(body.get('Signature')).toBe(md5(`P${credential.MERCHANT_ID}${refId}FTRAN-150.00${credential.SECRET_KEY}`));
		});

		it('fails without an acquirer transaction id', async () => {
			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('MISSING_TXN_ID');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
