const crypto = require('crypto');

const { AirwallexSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOne: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(null) })),
}));
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(),
	// Default to a successful status flip so the order $inc happens; tests that
	// exercise the idempotency guard override with modifiedCount: 0.
	updateOne: jest.fn(() => Promise.resolve({ modifiedCount: 1 })),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount * 100) }));
// AppLogger reads env-backed logger config that is absent under jest; stub the
// logger and its enrichment helpers (mirrors the NSL suite).
jest.mock('../../../../../shared/loggers/AppLogger.js', () => {
	return function AppLogger() {
		return {
			info: jest.fn(),
			error: jest.fn(),
			warn: jest.fn(),
			debug: jest.fn(),
			child: jest.fn(function () {
				return this;
			}),
		};
	};
});
jest.mock('../../../../../shared/utils/logger.js', () => ({
	logWithEnrichment: jest.fn(),
	enrichLogWithOrder: jest.fn(),
	enrichLogWithOrderAxios: jest.fn(),
	getStep: jest.fn(),
	extraLogger: jest.fn(),
}));

describe('AirwallexSeamlessClient', () => {
	let client;
	const reqId = 'REQ-AWX-SL';
	const credential = {
		CLIENT_ID: 'cid_abc',
		API_KEY: 'key_xyz',
		WEBHOOK_SECRET: 'whsec_123',
		BASE_URL: 'https://api-demo.airwallex.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'sgd',
		amount: 499.0,
		desc: 'Order desc',
		merchant_order_token: 'MORD-1',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '9999999999',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'John Doe',
			},
		},
	};

	beforeEach(() => {
		client = new AirwallexSeamlessClient();
		jest.clearAllMocks();
	});
	describe('createOrder', () => {
		it('rejects a non-CARD payment method without calling Airwallex', async () => {
			const res = await client.createOrder(
				reqId,
				{ ...order, payment_method_details: { type: 'WALLET' } },
				null,
				credential
			);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns the response URL when the confirm SUCCEEDED', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { token: 'BEARER-1' } }) // login
				.mockResolvedValueOnce({ data: { id: 'int_1', status: 'REQUIRES_PAYMENT_METHOD' } }) // create
				.mockResolvedValueOnce({ data: { id: 'int_1', status: 'SUCCEEDED' } }); // confirm

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.acquirer_type).toBe('AIRWALLEX_SL');
			expect(res.data.status_code).toBe('SUCCEEDED');
			expect(res.data.payment_id).toBe('int_1');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ acquirer_transaction_id: 'int_1', temp_order_id: 'int_1' }
			);
		});

		it('redirects to the 3DS next_action url when customer action is required', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { id: 'int_1', status: 'REQUIRES_PAYMENT_METHOD' } })
				.mockResolvedValueOnce({
					data: {
						id: 'int_1',
						status: 'REQUIRES_CUSTOMER_ACTION',
						next_action: { url: 'https://3ds.airwallex.com/redirect/abc' },
					},
				});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.acquirer_type).toBe('AIRWALLEX_SL');
			expect(res.acquirer_transaction_id).toBe('int_1');
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('POST_FORM');
			expect(res.render_data.action_url).toBe('https://3ds.airwallex.com/redirect/abc');
			expect(res.render_data.method).toBe('GET');
		});

		it('persists an ACQUIRER failure_reason on a synchronous decline', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { id: 'int_1', status: 'REQUIRES_PAYMENT_METHOD' } })
				.mockResolvedValueOnce({
					data: {
						id: 'int_1',
						status: 'FAILED',
						latest_payment_attempt: {
							provider_original_response_code: '51',
							provider_decline_reason: 'Insufficient funds',
						},
					},
				});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.acquirer_down).toBe(false);
			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '51',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a SUCCEEDED intent and records the attempt id', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'int_1',
					status: 'SUCCEEDED',
					merchant_order_id: 'MORD-1',
					latest_payment_attempt: { id: 'att_1' },
				},
			});

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'int_1' }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCEEDED');
			expect(res.data.payment_id).toBe('att_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'att_1' });
		});

		it('classifies a FAILED intent as ACQUIRER with AUTHORIZATION step', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'int_1',
					status: 'FAILED',
					latest_payment_attempt: {
						id: 'att_2',
						provider_original_response_code: '05',
						provider_decline_reason: 'Do not honour',
					},
				},
			});

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'int_1' }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});
	});

	describe('refund', () => {
		it('converts the amount and posts a refund', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { token: 'BEARER-1' } }) // login
				.mockResolvedValueOnce({ data: { id: 'ref_1', status: 'RECEIVED' } }); // refund

			const res = await client.refund(reqId, { ...order, temp_order_id: 'int_1' }, credential, 10);

			expect(convertRefundAmount).toHaveBeenCalledWith(10, 'AIRWALLEX', 'SL');
			expect(res.success).toBe(true);
			expect(res.refundid).toBe('ref_1');
			const refundCall = axios.post.mock.calls[1];
			expect(refundCall[0]).toBe('https://api-demo.airwallex.com/api/v1/pa/refunds/create');
			expect(refundCall[1]).toMatchObject({ payment_intent_id: 'int_1', amount: 1000 });
		});
	});

	// Regression guard: the acquirerWebHook controller's enrichLogWithOrder (which
	// populates payflowTxnId/merchantOrderToken/merchantId/amount/currency on the
	// Kibana log for ACQ_AIRWALLEX_..._WEBHOOK_RES) reads `order` and `acqName` off
	// this return — the same shape Razorpay/PayGlocal's webhook() already provide.
	// Without them the fields were blank on every Airwallex webhook log line even
	// though merchant_order_id is present in the raw payload.
	describe('webhook', () => {
		const buildSignedEnvelope = (intentOverrides = {}) => {
			const rawBody = JSON.stringify({
				data: { object: { id: 'int_1', status: 'SUCCEEDED', merchant_order_id: 'MORD-1', ...intentOverrides } },
			});
			const timestamp = '1700000000';
			const signature = crypto
				.createHmac('sha256', credential.WEBHOOK_SECRET)
				.update(`${timestamp}${rawBody}`)
				.digest('hex');
			return { headers: { 'x-timestamp': timestamp, 'x-signature': signature }, rawBody, body: JSON.parse(rawBody) };
		};

		it('verifies a valid signature', async () => {
			const res = await client.webhook(reqId, buildSignedEnvelope(), credential);
			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('int_1');
		});

		it('rejects a tampered signature', async () => {
			const res = await client.webhook(
				reqId,
				{ headers: { 'x-timestamp': '1700000000', 'x-signature': 'deadbeef' }, rawBody: '{}', body: {} },
				credential
			);
			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});

		it('returns order and acqName for log enrichment when the order is found', async () => {
			Order.findOne.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValue({ trans_id: 'TXN-1', merchant: { mid: 'MID-1' } }),
			});

			const res = await client.webhook(reqId, buildSignedEnvelope(), credential);

			expect(res.acqName).toBe('AIRWALLEX_SL');
			expect(res.order).toMatchObject({ trans_id: 'TXN-1' });
			expect(res.transaction_id).toBe('TXN-1');
		});

		it('falls back to merchant_order_id for transaction_id when no order matches', async () => {
			const res = await client.webhook(reqId, buildSignedEnvelope(), credential);

			expect(res.order).toBeNull();
			expect(res.transaction_id).toBe('MORD-1');
		});
	});
});
