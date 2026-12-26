const crypto = require('crypto');

const { SquareNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('SquareNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-SQ-NSL';
	const credential = {
		ACCESS_TOKEN: 'sq_access_token',
		LOCATION_ID: 'LOC-1',
		SIGNATURE_KEY: 'sig_key_123',
		NOTIFICATION_URL: 'https://merchant.example.com/core/acquirer_webhook/square',
		BASE_URL: 'https://connect.squareupsandbox.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 49.99,
		ord_title: 'Order title',
		desc: 'desc',
		temp_order_id: '',
		acquirer_transaction_id: '',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new SquareNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the payment link url and saves the Square order id', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payment_link: { id: 'PL-1', url: 'https://square.link/u/abc', order_id: 'SQORD-1' },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://square.link/u/abc');
			expect(res.acquirer_type).toBe('SQUARE_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'SQORD-1' });

			// Amount must be sent in MINOR units (cents), currency upper-cased.
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://connect.squareupsandbox.com/v2/online-checkout/payment-links');
			expect(payload.quick_pay.price_money).toEqual({ amount: 4999, currency: 'USD' });
			expect(payload.quick_pay.location_id).toBe('LOC-1');
			expect(payload.idempotency_key).toBe('TXN-1');
			expect(payload.checkout_options.redirect_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { ACCESS_TOKEN: '', LOCATION_ID: '' });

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

		it('classifies a Square errors[] rejection as ACQUIRER on a non-success response', async () => {
			axios.post.mockResolvedValueOnce({
				data: { errors: [{ code: 'INVALID_LOCATION', detail: 'Location not found' }] },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_LOCATION',
						message: 'Location not found',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a COMPLETED Square order and records the payment id', async () => {
			axios.get.mockResolvedValueOnce({
				data: { order: { id: 'SQORD-1', state: 'COMPLETED', tenders: [{ payment_id: 'PAY-1' }] } },
			});
			const ord = { ...order, temp_order_id: 'SQORD-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('COMPLETED');
			expect(res.data.payment_id).toBe('PAY-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PAY-1' });
			expect(axios.get.mock.calls[0][0]).toBe('https://connect.squareupsandbox.com/v2/orders/SQORD-1');
		});

		it('classifies a CANCELED Square order as a USER failure', async () => {
			axios.get.mockResolvedValueOnce({
				data: { order: { id: 'SQORD-2', state: 'CANCELED', tenders: [] } },
			});
			const ord = { ...order, temp_order_id: 'SQORD-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCELED');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no Square order reference is present', async () => {
			const ord = { ...order, temp_order_id: '', callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		const body = {
			type: 'payment.updated',
			data: { object: { payment: { id: 'PAY-1', order_id: 'SQORD-1', status: 'COMPLETED' } } },
		};
		const rawBody = JSON.stringify(body);

		it('verifies a valid x-square-hmacsha256-signature', async () => {
			const signature = crypto
				.createHmac('sha256', credential.SIGNATURE_KEY)
				.update(`${credential.NOTIFICATION_URL}${rawBody}`)
				.digest('base64');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-square-hmacsha256-signature': signature }, rawBody, body },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('PAY-1');
			expect(res.data.payment_ref).toBe('SQORD-1');
		});

		it('rejects a tampered signature', async () => {
			const res = await client.webhook(
				reqId,
				{ headers: { 'x-square-hmacsha256-signature': 'dGFtcGVyZWQ=' }, rawBody, body },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});

		it('classifies a verified FAILED payment as ACQUIRER', async () => {
			const failedBody = {
				type: 'payment.updated',
				data: { object: { payment: { id: 'PAY-2', order_id: 'SQORD-2', status: 'FAILED' } } },
			};
			const failedRaw = JSON.stringify(failedBody);
			const signature = crypto
				.createHmac('sha256', credential.SIGNATURE_KEY)
				.update(`${credential.NOTIFICATION_URL}${failedRaw}`)
				.digest('base64');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-square-hmacsha256-signature': signature }, rawBody: failedRaw, body: failedBody },
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
		});
	});

	describe('refund', () => {
		it('posts a minor-unit refund against the payment id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { refund: { id: 'RF-1', status: 'PENDING', payment_id: 'PAY-1' } },
			});
			const ord = { ...order, acquirer_transaction_id: 'PAY-1' };

			const res = await client.refund(reqId, ord, credential, 4999);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('PENDING');
			expect(res.payment_id).toBe('PAY-1');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://connect.squareupsandbox.com/v2/refunds');
			expect(payload.payment_id).toBe('PAY-1');
			expect(payload.amount_money).toEqual({ amount: 4999, currency: 'USD' });
		});

		it('returns failure with the Square error detail on a rejected refund', async () => {
			axios.post.mockResolvedValueOnce({
				data: { errors: [{ code: 'INSUFFICIENT_FUNDS', detail: 'Not enough balance to refund' }] },
			});
			const ord = { ...order, acquirer_transaction_id: 'PAY-1' };

			const res = await client.refund(reqId, ord, credential, 4999);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Not enough balance to refund');
		});
	});
});
