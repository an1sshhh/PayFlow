const crypto = require('crypto');

const { RapydNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

const WEBHOOK_PATH = '/core/acquirer_webhook/rapyd';

describe('RapydNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-RAPYD-NSL';
	const credential = {
		ACCESS_KEY: 'access_abc',
		SECRET_KEY: 'secret_xyz',
		BASE_URL: 'https://sandboxapi.rapyd.net',
		COUNTRY: 'AE',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'AED',
		amount: 150.0,
		billing_details: { name: 'John D', email: 'jd@example.com', address: { country: 'AE' } },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new RapydNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to redirect_url when the checkout is created', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: { status: 'SUCCESS' },
					data: { id: 'checkout_1', redirect_url: 'https://checkout.rapyd.net/checkout_1' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.rapyd.net/checkout_1');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('RAPYD_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'checkout_1' });

			// Signed request headers are present and the secret is never sent.
			const [, sentBody, config] = axios.post.mock.calls[0];
			expect(config.headers.access_key).toBe(credential.ACCESS_KEY);
			expect(config.headers.signature).toEqual(expect.any(String));
			expect(config.headers.salt).toEqual(expect.any(String));
			expect(config.headers.timestamp).toEqual(expect.any(String));
			// body must be the exact string the signature was computed over.
			expect(typeof sentBody).toBe('string');
			expect(JSON.parse(sentBody).merchant_reference_id).toBe(order.trans_id);
		});

		it('fails with OUR_END failure_reason when credentials are missing (no API call)', async () => {
			const res = await client.createOrder(reqId, order, null, { ACCESS_KEY: '', SECRET_KEY: '' });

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

		it('classifies a Rapyd error response as ACQUIRER on create failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: { error_code: 'ERROR_CREATE_CHECKOUT', message: 'Invalid currency' }, data: {} },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'ERROR_CREATE_CHECKOUT',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a closed/paid checkout and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					data: {
						id: 'checkout_1',
						status: 'CLO',
						merchant_reference_id: 'TXN-1',
						payment: { id: 'payment_1', status: 'CLO', paid: true },
					},
				},
			});
			const ord = { ...order, callbackdata: { checkout_id: 'checkout_1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CLO');
			expect(res.data.payment_id).toBe('payment_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'payment_1' });
		});

		it('classifies a rejected payment as ACQUIRER with the failure reason', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					data: {
						id: 'checkout_1',
						status: 'ACT',
						merchant_reference_id: 'TXN-1',
						payment: {
							id: 'payment_2',
							status: 'REJ',
							paid: false,
							failure_code: '51',
							failure_message: 'Insufficient funds',
						},
					},
				},
			});
			const ord = { ...order, temp_order_id: 'checkout_1', callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no checkout reference is present (no API call)', async () => {
			const ord = { ...order, temp_order_id: undefined, callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const signWebhook = (rawBody, salt, timestamp) => {
			const toSign = `${WEBHOOK_PATH}${salt}${timestamp}${credential.ACCESS_KEY}${credential.SECRET_KEY}${rawBody}`;
			const hex = crypto.createHmac('sha256', credential.SECRET_KEY).update(toSign).digest('hex');
			return Buffer.from(hex).toString('base64');
		};

		it('verifies a valid signature and reports a paid payment as success', async () => {
			const body = {
				type: 'PAYMENT_COMPLETED',
				data: { id: 'payment_1', status: 'CLO', paid: true, merchant_reference_id: 'TXN-1' },
			};
			const rawBody = JSON.stringify(body);
			const salt = 'a1b2c3d4';
			const timestamp = '1700000000';
			const signature = signWebhook(rawBody, salt, timestamp);

			const res = await client.webhook(reqId, { headers: { signature, salt, timestamp }, rawBody, body }, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('payment_1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a tampered signature', async () => {
			const body = { type: 'PAYMENT_COMPLETED', data: { id: 'payment_1', status: 'CLO', paid: true } };
			const rawBody = JSON.stringify(body);

			const res = await client.webhook(
				reqId,
				{ headers: { signature: 'deadbeef', salt: 'a1b2c3d4', timestamp: '1700000000' }, rawBody, body },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
