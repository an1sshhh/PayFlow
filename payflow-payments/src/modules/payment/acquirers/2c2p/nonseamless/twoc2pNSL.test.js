const jwt = require('jsonwebtoken');

const { Twoc2pNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

// jsonwebtoken is REAL here — sign/verify round-trip with the test secret so the
// client's jwt.verify of the mocked acquirer response succeeds.
jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('Twoc2pNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-2C2P-NSL';
	const credential = {
		MERCHANT_ID: 'JT01',
		SECRET_KEY: 'test_secret_key_2c2p',
		BASE_URL: 'https://sandbox-pgw.2c2p.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'THB',
		amount: 100.0,
		ord_title: 'Order title',
		desc: 'desc',
	};

	const sign = (obj) => jwt.sign(obj, credential.SECRET_KEY, { algorithm: 'HS256' });

	beforeEach(() => {
		client = new Twoc2pNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to webPaymentUrl when the payment token is created (0000)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payload: sign({
						respCode: '0000',
						respDesc: 'Success',
						paymentToken: 'PT-123',
						webPaymentUrl: 'https://sandbox-pgw.2c2p.com/payment/4.3/#/PT-123',
					}),
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox-pgw.2c2p.com/payment/4.3/#/PT-123');
			expect(res.acquirer_type).toBe('2C2P_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PT-123' });

			// The signed request body carries the numeric currency code + return urls.
			const [, requestBody] = axios.post.mock.calls[0];
			const decodedReq = jwt.verify(requestBody.payload, credential.SECRET_KEY);
			expect(decodedReq.currencyCode).toBe('764');
			expect(decodedReq.amount).toBe(100);
			expect(decodedReq.frontendReturnUrl).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(decodedReq.backendReturnUrl).toBe('https://merchant.example.com/core/acquirer_webhook/2c2p');
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', SECRET_KEY: '' });

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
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
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a non-0000 token response as an ACQUIRER failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: { payload: sign({ respCode: '2001', respDesc: 'Transaction declined by issuer' }) },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '2001',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success when respCode 0000 and status S (settled) and records tranRef', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payload: sign({ respCode: '0000', status: 'S', tranRef: 'TR-1', invoiceNo: 'TXN-1', amount: 100 }),
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('S');
			expect(res.data.payment_id).toBe('TR-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'TR-1' });
		});

		it('classifies a failed (F) status as an ACQUIRER failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payload: sign({ respCode: '2001', status: 'F', tranRef: 'TR-2', respDesc: 'Transaction declined by issuer' }),
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('2001');
			expect(res.data.failure_message).toBe('Transaction declined by issuer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});
	});

	describe('webhook', () => {
		it('verifies a valid signed payload and reads the result', async () => {
			const payload = sign({ respCode: '0000', status: 'A', tranRef: 'TR-1', invoiceNo: 'TXN-1' });

			const res = await client.webhook(reqId, { payload }, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('TR-1');
			expect(res.data.payment_ref).toBe('TXN-1');
		});

		it('rejects a tampered payload (bad signature -> verified false, OUR_END)', async () => {
			const forged = jwt.sign({ respCode: '0000', status: 'A', tranRef: 'TR-9' }, 'wrong_secret', {
				algorithm: 'HS256',
			});

			const res = await client.webhook(reqId, { payload: forged }, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});
	});
});
