const crypto = require('crypto');

const { AuthorizenetNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('AuthorizenetNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ANET-NSL';
	const credential = {
		API_LOGIN_ID: 'login_abc',
		TRANSACTION_KEY: 'txnkey_xyz',
		SIGNATURE_KEY: 'F'.repeat(128),
		BASE_URL: 'https://apitest.authorize.net',
		HOSTED_URL: 'https://test.authorize.net/payment/payment',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 49.9,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new AuthorizenetNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns a POST_FORM with the hosted page token on resultCode Ok', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					token: 'HOSTED-TOKEN-1',
					messages: { resultCode: 'Ok', message: [{ code: 'I00001', text: 'Successful.' }] },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.type).toBe('POST_FORM');
			expect(res.render_data.method).toBe('POST');
			expect(res.render_data.action_url).toBe(credential.HOSTED_URL);
			expect(res.render_data.form_fields).toEqual({ token: 'HOSTED-TOKEN-1' });
			expect(res.acquirer_type).toBe('AUTHORIZENET_NSL');

			// amount sent as major units with 2 decimals
			const sentBody = axios.post.mock.calls[0][1];
			expect(sentBody.getHostedPaymentPageRequest.transactionRequest.amount).toBe('49.90');
			expect(sentBody.getHostedPaymentPageRequest.transactionRequest.currencyCode).toBe('USD');
		});

		it('parses a BOM-prefixed string response and still returns the token', async () => {
			const bom = '\uFEFF';
			axios.post.mockResolvedValueOnce({
				data: `${bom}${JSON.stringify({ token: 'HOSTED-TOKEN-2', messages: { resultCode: 'Ok' } })}`,
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_data.form_fields.token).toBe('HOSTED-TOKEN-2');
		});

		it('fails with OUR_END failure_reason when credentials are missing and does not call the API', async () => {
			const res = await client.createOrder(reqId, order, null, { API_LOGIN_ID: '', TRANSACTION_KEY: '' });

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

		it('classifies an API Error resultCode as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					token: null,
					messages: { resultCode: 'Error', message: [{ code: 'E00027', text: 'The transaction was unsuccessful.' }] },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'E00027',
						message: 'The transaction was unsuccessful.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for settledSuccessfully and records the transaction id', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					transaction: {
						transId: '60000001',
						transactionStatus: 'settledSuccessfully',
						responseCode: 1,
						order: { invoiceNumber: 'TXN-1' },
					},
					messages: { resultCode: 'Ok' },
				},
			});
			const ord = { ...order, callbackdata: { transId: '60000001' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('settledSuccessfully');
			expect(res.data.payment_id).toBe('60000001');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: '60000001' });
		});

		it('classifies a declined transaction as ACQUIRER with failure fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					transaction: {
						transId: '60000002',
						transactionStatus: 'declined',
						responseCode: 2,
						responseReasonDescription: 'This transaction has been declined.',
					},
					messages: { resultCode: 'Ok' },
				},
			});
			const ord = { ...order, callbackdata: { transId: '60000002' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('2');
			expect(res.data.failure_message).toBe('This transaction has been declined.');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no transaction reference is present', async () => {
			const ord = { ...order, callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('verifies a valid X-ANET-Signature and succeeds on responseCode 1', async () => {
			const rawBody = JSON.stringify({
				eventType: 'net.authorize.payment.authcapture.created',
				payload: { responseCode: 1, id: '60000003', invoiceNumber: 'TXN-1' },
			});
			const sig = crypto.createHmac('sha512', credential.SIGNATURE_KEY).update(rawBody).digest('hex').toUpperCase();

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-anet-signature': `sha512=${sig}` }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('60000003');
		});

		it('rejects a tampered signature as OUR_END/WEBHOOK', async () => {
			const rawBody = JSON.stringify({ payload: { responseCode: 1, id: '60000004' } });

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-anet-signature': 'sha512=deadbeef' }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
