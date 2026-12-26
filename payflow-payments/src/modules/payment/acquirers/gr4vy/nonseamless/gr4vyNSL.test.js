const { Gr4vyNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('Gr4vyNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-G4-NSL';
	const credential = {
		GR4VY_ID: 'vernost',
		API_TOKEN: 'tok_test_123',
		WEBHOOK_SECRET: 'whsec_123',
	};
	const order = {
		_id: 'OID-G4-1',
		trans_id: 'TXN-G4-1',
		curr_code: 'USD',
		amount: 250.5,
		customer_email: 'jd@example.com',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new Gr4vyNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates a checkout session (minor units) and redirects to the returned hosted url', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'cs_1', url: 'https://checkout.vernost.gr4vy.app/session/cs_1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.vernost.gr4vy.app/session/cs_1');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('GR4VY_NSL');
			// Multi-tenant base URL derived from GR4VY_ID; amount in MINOR units.
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.vernost.gr4vy.app/checkout/sessions',
				expect.objectContaining({ amount: 25050, currency: 'USD', external_identifier: 'TXN-G4-1' }),
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok_test_123' }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'cs_1' });
		});

		it('falls back to the configured HOSTED_URL Embed page when the session has no url', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'cs_2' } });

			const res = await client.createOrder(reqId, order, null, {
				...credential,
				HOSTED_URL: 'https://pay.example.com/gr4vy',
			});

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toContain('https://pay.example.com/gr4vy?session_id=cs_2');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, {});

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

		it('classifies a Gr4vy API rejection body on exception', async () => {
			axios.post.mockRejectedValueOnce({
				response: { status: 401, data: { type: 'error', code: 'unauthorized', message: 'Invalid token' } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'unauthorized',
						message: 'Invalid token',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a captured transaction and records the transaction id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { id: 'tr_1', status: 'capture_succeeded', external_identifier: 'TXN-G4-1' },
			});
			const ord = { ...order, temp_order_id: 'cs_1', callbackdata: { transaction_id: 'tr_1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('capture_succeeded');
			expect(res.data.payment_id).toBe('tr_1');
			expect(res.data.payment_ref).toBe('TXN-G4-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith('https://api.vernost.gr4vy.app/transactions/tr_1', expect.any(Object));
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'tr_1' });
		});

		it('classifies a declined transaction as ACQUIRER (downstream decline via the orchestrator)', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'tr_2',
					status: 'authorization_declined',
					error_code: 'card_declined',
					raw_response_description: 'Do not honour',
				},
			});
			const ord = { ...order, temp_order_id: 'cs_1', callbackdata: { transaction_id: 'tr_2' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('authorization_declined');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('card_declined');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('does not emit failure fields for a pending transaction', async () => {
			axios.get.mockResolvedValueOnce({ data: { id: 'tr_3', status: 'buyer_approval_pending' } });
			const ord = { ...order, temp_order_id: 'cs_1', callbackdata: { transaction_id: 'tr_3' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns OUR_END failure when no transaction reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refund against the transaction', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_1', status: 'succeeded' } });
			const ord = { ...order, acquirer_transaction_id: 'tr_1' };

			const res = await client.refund(reqId, ord, credential, 25050);

			expect(res.success).toBe(true);
			expect(res.refundid).toBe('rf_1');
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.vernost.gr4vy.app/transactions/tr_1/refunds',
				expect.objectContaining({ amount: expect.any(Number) }),
				expect.any(Object)
			);
		});
	});

	describe('webhook', () => {
		const crypto = require('crypto');

		it('verifies a valid signature and classifies a failed transaction', async () => {
			const body = { target: { id: 'tr_9', status: 'authorization_failed', error_code: 'card_declined' } };
			const rawBody = JSON.stringify(body);
			const signature = crypto.createHmac('sha256', credential.WEBHOOK_SECRET).update(rawBody).digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-gr4vy-signature': signature }, rawBody, body },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.payment_id).toBe('tr_9');
			expect(res.data.failure_source).toBe('ACQUIRER');
		});

		it('rejects a tampered signature', async () => {
			const body = { target: { id: 'tr_9', status: 'capture_succeeded' } };
			const res = await client.webhook(
				reqId,
				{ headers: { 'x-gr4vy-signature': 'deadbeef' }, rawBody: JSON.stringify(body), body },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
