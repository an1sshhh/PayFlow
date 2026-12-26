const crypto = require('crypto');

const { GocardlessNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('GocardlessNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-GC-NSL';
	const credential = {
		ACCESS_TOKEN: 'live_token_abc',
		WEBHOOK_SECRET: 'whsec_123',
		BASE_URL: 'https://api-sandbox.gocardless.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'GBP',
		amount: 499.0,
		desc: 'Order description',
		ord_title: 'Order title',
		temp_order_id: '',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new GocardlessNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a billing request + flow and redirects to the authorisation url', async () => {
			axios.post.mockResolvedValueOnce({ data: { billing_requests: { id: 'BRQ123' } } }).mockResolvedValueOnce({
				data: { billing_request_flows: { id: 'BRF123', authorisation_url: 'https://pay.gocardless.com/brf/BRF123' } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://pay.gocardless.com/brf/BRF123');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('GOCARDLESS_NSL');

			// Step 1 — billing request with MINOR units + Idempotency-Key.
			const [brUrl, brPayload, brOptions] = axios.post.mock.calls[0];
			expect(brUrl).toBe('https://api-sandbox.gocardless.com/billing_requests');
			expect(brPayload.billing_request.payment_request).toEqual({
				description: 'Order description',
				amount: 49900,
				currency: 'GBP',
			});
			expect(brOptions.headers.Authorization).toBe('Bearer live_token_abc');
			expect(brOptions.headers['GoCardless-Version']).toBe('2015-07-06');
			expect(brOptions.headers['Idempotency-Key']).toBe('TXN-1');

			// Step 2 — flow with redirect/exit URIs linked to the billing request.
			const [flowUrl, flowPayload] = axios.post.mock.calls[1];
			expect(flowUrl).toBe('https://api-sandbox.gocardless.com/billing_request_flows');
			expect(flowPayload.billing_request_flows).toEqual({
				redirect_uri: 'https://merchant.example.com/core/payment/response/OID-1',
				exit_uri: 'https://merchant.example.com/core/payment/response/OID-1',
				links: { billing_request: 'BRQ123' },
			});

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'BRQ123' });
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { ACCESS_TOKEN: '' });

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

		it('classifies an acquirer rejection as ACQUIRER when no billing request id is returned', async () => {
			axios.post.mockResolvedValueOnce({ data: {} });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'CREATE_BILLING_REQUEST_FAILED',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a fulfilled billing request with a confirmed payment', async () => {
			axios.get
				.mockResolvedValueOnce({
					data: {
						billing_requests: { id: 'BRQ123', status: 'fulfilled', links: { payment_request_payment: 'PM123' } },
					},
				})
				.mockResolvedValueOnce({ data: { payments: { id: 'PM123', status: 'confirmed' } } });
			const ord = { ...order, temp_order_id: 'BRQ123' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('confirmed');
			expect(res.data.payment_id).toBe('PM123');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PM123' });
		});

		it('treats an async submitted payment as accepted (direct debit settles later)', async () => {
			axios.get
				.mockResolvedValueOnce({
					data: {
						billing_requests: { id: 'BRQ123', status: 'fulfilled', links: { payment_request_payment: 'PM124' } },
					},
				})
				.mockResolvedValueOnce({ data: { payments: { id: 'PM124', status: 'submitted' } } });
			const ord = { ...order, temp_order_id: 'BRQ123' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('submitted');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a failed payment as ACQUIRER', async () => {
			axios.get
				.mockResolvedValueOnce({
					data: {
						billing_requests: { id: 'BRQ123', status: 'fulfilled', links: { payment_request_payment: 'PM125' } },
					},
				})
				.mockResolvedValueOnce({ data: { payments: { id: 'PM125', status: 'failed' } } });
			const ord = { ...order, temp_order_id: 'BRQ123' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a cancelled billing request as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { billing_requests: { id: 'BRQ123', status: 'cancelled', links: {} } },
			});
			const ord = { ...order, temp_order_id: 'BRQ123' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('cancelled');
			expect(res.data.failure_source).toBe('USER');
			expect(axios.get).toHaveBeenCalledTimes(1);
		});

		it('returns OUR_END failure when no billing request reference is present', async () => {
			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const buildSignedWebhook = (body) => {
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(rawBody).digest('hex');
			return { headers: { 'webhook-signature': signature }, rawBody, body };
		};

		it('verifies a valid HMAC signature and reports a confirmed payment', async () => {
			const body = {
				events: [
					{
						id: 'EV1',
						resource_type: 'payments',
						action: 'confirmed',
						links: { payment: 'PM123', billing_request: 'BRQ123' },
					},
				],
			};

			const res = await client.webhook(reqId, buildSignedWebhook(body), credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('confirmed');
			expect(res.data.payment_id).toBe('PM123');
			expect(res.data.payment_ref).toBe('BRQ123');
		});

		it('classifies a verified failed payment event as ACQUIRER', async () => {
			const body = {
				events: [
					{
						id: 'EV2',
						resource_type: 'payments',
						action: 'failed',
						details: { cause: 'insufficient_funds', description: 'The customer had insufficient funds' },
						links: { payment: 'PM126' },
					},
				],
			};

			const res = await client.webhook(reqId, buildSignedWebhook(body), credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('insufficient_funds');
			expect(res.data.failure_message).toBe('The customer had insufficient funds');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects a tampered signature', async () => {
			const body = { events: [{ resource_type: 'payments', action: 'confirmed', links: { payment: 'PM123' } }] };
			const res = await client.webhook(
				reqId,
				{ headers: { 'webhook-signature': 'deadbeef' }, rawBody: JSON.stringify(body), body },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
