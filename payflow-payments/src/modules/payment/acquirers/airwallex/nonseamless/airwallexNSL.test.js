const crypto = require('crypto');

const { AirwallexNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');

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
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(),
	// Default to a successful status flip so the order $inc happens; tests that
	// exercise the idempotency guard override with modifiedCount: 0.
	updateOne: jest.fn(() => Promise.resolve({ modifiedCount: 1 })),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
// `common.js` loads the shared cache module (open handles); mirror the razorpay
// suite and stub it — refund() is not exercised here.
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn() }));
// AppLogger reads env-backed logger config that is absent under jest; mirror the
// razorpay NSL suite and stub both the logger and its enrichment helpers.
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

describe('AirwallexNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-AWX-NSL';
	const credential = {
		CLIENT_ID: 'cid_abc',
		API_KEY: 'key_xyz',
		WEBHOOK_SECRET: 'whsec_123',
		BASE_URL: 'https://api-demo.airwallex.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'SGD',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '9999999999' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new AirwallexNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates, creates an intent, and renders the SDK checkout page', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { token: 'BEARER-1' } }) // login
				.mockResolvedValueOnce({ data: { id: 'int_1', client_secret: 'cs_1', status: 'REQUIRES_PAYMENT_METHOD' } }); // intent

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('airwallex_checkout');
			expect(res.render_data.form_fields).toMatchObject({
				sdkUrl: 'https://static.airwallex.com/components/sdk/v1/index.js',
				env: 'demo',
				intent_id: 'int_1',
				client_secret: 'cs_1',
				currency: 'SGD',
				successUrl: 'https://merchant.example.com/core/payment/response/OID-1',
				failUrl: 'https://merchant.example.com/core/payment/response/OID-1',
				cancelUrl: 'https://merchant.example.com/core/payment/response/OID-1',
			});
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'int_1' });
		});

		it('resolves the SDK env from the API host and honours an explicit override', async () => {
			const mockIntent = () =>
				axios.post
					.mockResolvedValueOnce({ data: { token: 'BEARER-1' } })
					.mockResolvedValueOnce({ data: { id: 'int_1', client_secret: 'cs_1' } });

			mockIntent();
			const sandbox = await client.createOrder(reqId, order, null, {
				...credential,
				BASE_URL: 'https://api.sandbox.airwallex.com',
			});
			expect(sandbox.render_data.form_fields.env).toBe('demo');

			jest.clearAllMocks();
			mockIntent();
			const prod = await client.createOrder(reqId, order, null, {
				...credential,
				BASE_URL: 'https://api.airwallex.com',
			});
			expect(prod.render_data.form_fields.env).toBe('prod');

			jest.clearAllMocks();
			mockIntent();
			const forced = await client.createOrder(reqId, order, null, { ...credential, SDK_ENV: 'prod' });
			expect(forced.render_data.form_fields.env).toBe('prod');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { CLIENT_ID: '', API_KEY: '' });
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

		it('classifies a create-intent rejection as ACQUIRER', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { code: 'invalid_amount', message: 'Amount too small' } });

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: 'invalid_amount', step: 'CREATE_ORDER' }),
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
			const ord = { ...order, callbackdata: { intent_id: 'int_1' } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCEEDED');
			expect(res.data.payment_id).toBe('att_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'att_1' });
		});

		it('classifies a FAILED intent as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'int_1',
					status: 'FAILED',
					latest_payment_attempt: {
						id: 'att_2',
						provider_original_response_code: '51',
						provider_decline_reason: 'Insufficient funds',
					},
				},
			});
			const ord = { ...order, callbackdata: { intent_id: 'int_1' } };

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a CANCELLED intent as USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({ data: { id: 'int_1', status: 'CANCELLED', latest_payment_attempt: {} } });
			const ord = { ...order, callbackdata: { intent_id: 'int_1' } };

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('returns OUR_END failure when no intent reference is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {}, temp_order_id: undefined }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	// Reconciliation mirrors the razorpay NSL `fetchAndUpdateRefunds`: match local
	// REFUND_PENDING / REFUND_FAILED records against the Airwallex refund list by
	// acq_refund_id and write the resolved status back to the refund record + order.
	describe('fetchAndUpdateRefunds', () => {
		const refundOrder = {
			...order,
			temp_order_id: 'int_1',
			status: 'REFUND_PENDING',
			amount: 888, // minor units -> 8.88 AED
		};
		// A pending refund record holds the pre-refund remaining amount (minor units).
		const refundDoc = (overrides = {}) => ({
			trans_id: 'TXN-1',
			acq_refund_id: 'rfd_1',
			status: 'REFUND_PENDING',
			amount: 8,
			remaining_amnt: 888,
			total_amount: 888,
			...overrides,
		});

		const mockRefundsList = (items) => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({ data: { items } });
		};

		it('fetches the refund list for the payment intent with the Airwallex refunds endpoint', async () => {
			mockRefundsList([]);
			Refund.find.mockResolvedValueOnce([]);

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.success).toBe(true);
			expect(axios.get).toHaveBeenCalledWith(
				'https://api-demo.airwallex.com/api/v1/pa/refunds',
				expect.objectContaining({
					params: { payment_intent_id: 'int_1', page_size: 200 },
					headers: { Authorization: 'Bearer BEARER-1' },
					metadata: expect.objectContaining({
						reqId,
						order: refundOrder,
						name: AcqName.airwallex,
						type: Type.nonseamless,
						steps: Steps.fetchRefunds,
					}),
				})
			);
		});

		it('marks a settled partial refund PARTIAL_REFUNDED and updates remaining + refunded_amount', async () => {
			// 0.08 AED (major on the API) == 8 minor units on the local record.
			mockRefundsList([{ id: 'rfd_1', status: 'SETTLED', amount: 0.08, payment_intent_id: 'int_1' }]);
			Refund.find.mockResolvedValueOnce([{ ...refundDoc(), toObject: () => ({ ...refundDoc() }) }]);

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.success).toBe(true);
			expect(res.refunds[0]).toMatchObject({ status: 'PARTIAL_REFUNDED', remaining_amnt: 880 });
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: refundOrder._id },
				{ status: 'PARTIAL_REFUNDED', $inc: { refunded_amount: 8 } }
			);
			expect(Refund.updateOne).toHaveBeenCalledWith(
				{ acq_refund_id: 'rfd_1', status: { $in: ['REFUND_PENDING', 'REFUND_FAILED'] } },
				{ status: 'PARTIAL_REFUNDED', remaining_amnt: 880 }
			);
		});

		it('marks a settled full refund REFUNDED with remaining 0', async () => {
			// 8.88 AED (major) == 888 minor units.
			mockRefundsList([{ id: 'rfd_1', status: 'SETTLED', amount: 8.88, payment_intent_id: 'int_1' }]);
			Refund.find.mockResolvedValueOnce([{ ...refundDoc(), toObject: () => ({ ...refundDoc() }) }]);

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.refunds[0]).toMatchObject({ status: 'REFUNDED', remaining_amnt: 0 });
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: refundOrder._id },
				{ status: 'REFUNDED', $inc: { refunded_amount: 888 } }
			);
		});

		it('recovers a REFUND_FAILED record that later settles at Airwallex', async () => {
			mockRefundsList([{ id: 'rfd_1', status: 'SETTLED', amount: 8.88 }]);
			Refund.find.mockResolvedValueOnce([
				{ ...refundDoc({ status: 'REFUND_FAILED' }), toObject: () => refundDoc({ status: 'REFUND_FAILED' }) },
			]);

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.refunds[0].status).toBe('REFUNDED');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: refundOrder._id },
				{ status: 'REFUNDED', $inc: { refunded_amount: 888 } }
			);
		});

		it('does not double-count refunded_amount when another poll already flipped the record', async () => {
			mockRefundsList([{ id: 'rfd_1', status: 'SETTLED', amount: 8.88 }]);
			Refund.find.mockResolvedValueOnce([{ ...refundDoc(), toObject: () => ({ ...refundDoc() }) }]);
			// A racing poll already transitioned the record: the guarded update matches
			// nothing, so this poll must not $inc the order again.
			Refund.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.refunds[0].status).toBe('REFUNDED');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it.each(['FAILED', 'CANCELLED', 'DECLINED', 'EXPIRED'])('marks a %s refund as REFUND_FAILED', async (status) => {
			mockRefundsList([{ id: 'rfd_1', status, amount: 0.08 }]);
			Refund.find.mockResolvedValueOnce([{ ...refundDoc(), toObject: () => ({ ...refundDoc() }) }]);

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.refunds[0].status).toBe('REFUND_FAILED');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: refundOrder._id }, { status: 'REFUND_FAILED' });
			expect(Refund.updateOne).toHaveBeenCalledWith(
				{ acq_refund_id: 'rfd_1' },
				{ status: 'REFUND_FAILED', remaining_amnt: 888 }
			);
		});

		it.each(['RECEIVED', 'PENDING', 'PROCESSING'])('keeps a %s refund as REFUND_PENDING', async (status) => {
			mockRefundsList([{ id: 'rfd_1', status, amount: 0.08 }]);
			Refund.find.mockResolvedValueOnce([{ ...refundDoc(), toObject: () => ({ ...refundDoc() }) }]);
			// The order is not yet REFUND_PENDING, so the status is written to it.
			const capturedOrder = { ...refundOrder, status: 'CAPTURED' };

			const res = await client.fetchAndUpdateRefunds(reqId, capturedOrder, credential);

			expect(res.refunds[0].status).toBe('REFUND_PENDING');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: capturedOrder._id }, { status: 'REFUND_PENDING' });
			expect(Refund.updateOne).toHaveBeenCalledWith(
				{ acq_refund_id: 'rfd_1' },
				{ status: 'REFUND_PENDING', remaining_amnt: 888 }
			);
		});

		it('skips the redundant order write when the order is already REFUND_PENDING', async () => {
			mockRefundsList([{ id: 'rfd_1', status: 'RECEIVED', amount: 0.08 }]);
			Refund.find.mockResolvedValueOnce([{ ...refundDoc(), toObject: () => ({ ...refundDoc() }) }]);

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.refunds[0].status).toBe('REFUND_PENDING');
			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(Refund.updateOne).toHaveBeenCalled();
		});

		it('keeps a record untouched when no matching Airwallex refund exists', async () => {
			mockRefundsList([{ id: 'rfd_other', status: 'SETTLED', amount: 1 }]);
			Refund.find.mockResolvedValueOnce([{ ...refundDoc(), toObject: () => ({ ...refundDoc() }) }]);

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.refunds[0].status).toBe('REFUND_PENDING');
			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(Refund.updateOne).not.toHaveBeenCalled();
		});

		it('returns success:false without an API call when the intent reference is missing', async () => {
			const res = await client.fetchAndUpdateRefunds(reqId, { ...order, temp_order_id: undefined }, credential);

			expect(res.success).toBe(false);
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('returns success:false when the refund list call fails', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockRejectedValueOnce({ response: { status: 500, data: { message: 'boom' } } });

			const res = await client.fetchAndUpdateRefunds(reqId, refundOrder, credential);

			expect(res.success).toBe(false);
			expect(res.refunds).toEqual([]);
		});
	});

	describe('statusCheck with refund reconciliation (refundCheck)', () => {
		const refundedOrder = (status = 'REFUND_PENDING') => ({
			...order,
			callbackdata: { intent_id: 'int_1' },
			temp_order_id: 'int_1',
			status,
			amount: 888, // minor units -> 8.88 AED
		});
		const toDoc = (doc) => ({ ...doc, toObject: () => ({ ...doc }) });

		// statusCheck authenticates once, then fetchAndUpdateRefunds authenticates
		// again for its own refunds-list call.
		const mockStatusFlow = (intent, refundsItems, refundDocs) => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } }); // statusCheck token
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } }); // refunds token
			axios.get.mockResolvedValueOnce({ data: intent }); // intent
			axios.get.mockResolvedValueOnce({ data: { items: refundsItems } }); // refunds list
			Refund.find.mockResolvedValueOnce(refundDocs);
		};

		// status_code carries Airwallex's own refund status because the acquirer's
		// status_mapping is keyed on those raw codes (aqcode); app-level values like
		// REFUND_PENDING would find no match and the service would skip both the
		// order status update and integration_response.
		it('reports the raw acquirer status while any refund is still in flight', async () => {
			mockStatusFlow(
				{ id: 'int_1', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1' } },
				[{ id: 'rfd_1', status: 'RECEIVED', amount: 0.08 }],
				[
					toDoc({
						trans_id: 'TXN-1',
						acq_refund_id: 'rfd_1',
						status: 'REFUND_PENDING',
						amount: 8,
						remaining_amnt: 888,
						total_amount: 888,
					}),
				]
			);

			const res = await client.statusCheck(reqId, refundedOrder(), credential);

			expect(res.data.status_code).toBe('RECEIVED');
		});

		// REFUND_FAILED rather than Airwallex's raw FAILED: FAILED is also a payment
		// intent status, so the raw code would map to a failed payment.
		it('returns REFUND_FAILED when a refund failed and none are pending', async () => {
			mockStatusFlow(
				{ id: 'int_1', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1' } },
				[{ id: 'rfd_1', status: 'FAILED', amount: 0.08 }],
				[
					toDoc({
						trans_id: 'TXN-1',
						acq_refund_id: 'rfd_1',
						status: 'REFUND_PENDING',
						amount: 8,
						remaining_amnt: 888,
						total_amount: 888,
					}),
				]
			);

			const res = await client.statusCheck(reqId, refundedOrder(), credential);

			expect(res.data.status_code).toBe('REFUND_FAILED');
		});

		it('reports the raw acquirer status when settled refunds cover the full order amount', async () => {
			mockStatusFlow(
				{ id: 'int_1', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1' } },
				[{ id: 'rfd_1', status: 'SETTLED', amount: 8.88 }],
				[
					toDoc({
						trans_id: 'TXN-1',
						acq_refund_id: 'rfd_1',
						status: 'REFUND_PENDING',
						amount: 888,
						remaining_amnt: 888,
						total_amount: 888,
					}),
				]
			);

			const res = await client.statusCheck(reqId, refundedOrder(), credential);

			expect(res.data.status_code).toBe('SETTLED');
			expect(res.success).toBe(true);
		});

		it('returns PARTIAL_REFUNDED when settled refunds cover only part of the order', async () => {
			mockStatusFlow(
				{ id: 'int_1', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1' } },
				[{ id: 'rfd_1', status: 'SETTLED', amount: 0.08 }],
				[
					toDoc({
						trans_id: 'TXN-1',
						acq_refund_id: 'rfd_1',
						status: 'REFUND_PENDING',
						amount: 8,
						remaining_amnt: 888,
						total_amount: 888,
					}),
				]
			);

			const res = await client.statusCheck(reqId, refundedOrder(), credential);

			expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
		});

		it('keeps REFUND_PENDING when Airwallex has no matching refund yet', async () => {
			// Mirrors razorpay: a local REFUND_PENDING record with no acquirer match
			// is kept as-is, so the refund-derived status stays REFUND_PENDING.
			mockStatusFlow(
				{ id: 'int_1', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1' } },
				[],
				[
					toDoc({
						trans_id: 'TXN-1',
						acq_refund_id: 'rfd_1',
						status: 'REFUND_PENDING',
						amount: 8,
						remaining_amnt: 888,
						total_amount: 888,
					}),
				]
			);

			const res = await client.statusCheck(reqId, refundedOrder(), credential);

			expect(res.data.status_code).toBe('REFUND_PENDING');
		});

		it('runs reconciliation even when refundCheck is not set but the order is REFUND_PENDING', async () => {
			mockStatusFlow(
				{ id: 'int_1', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1' } },
				[{ id: 'rfd_1', status: 'SETTLED', amount: 8.88 }],
				[
					toDoc({
						trans_id: 'TXN-1',
						acq_refund_id: 'rfd_1',
						status: 'REFUND_PENDING',
						amount: 888,
						remaining_amnt: 888,
						total_amount: 888,
					}),
				]
			);

			const res = await client.statusCheck(reqId, refundedOrder('REFUND_PENDING'), credential);

			expect(res.data.status_code).toBe('SETTLED');
		});
	});

	describe('webhook', () => {
		it('verifies a valid signature', async () => {
			const rawBody = JSON.stringify({
				data: { object: { id: 'int_1', status: 'SUCCEEDED', merchant_order_id: 'MORD-1' } },
			});
			const timestamp = '1700000000';
			const signature = crypto
				.createHmac('sha256', credential.WEBHOOK_SECRET)
				.update(`${timestamp}${rawBody}`)
				.digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-timestamp': timestamp, 'x-signature': signature }, rawBody, body: JSON.parse(rawBody) },
				credential
			);
			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('int_1');
		});

		it('rejects a tampered signature', async () => {
			const rawBody = JSON.stringify({ data: { object: { id: 'int_1', status: 'SUCCEEDED' } } });
			const res = await client.webhook(
				reqId,
				{ headers: { 'x-timestamp': '1700000000', 'x-signature': 'deadbeef' }, rawBody, body: JSON.parse(rawBody) },
				credential
			);
			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});

		// Regression guard: the acquirerWebHook controller's enrichLogWithOrder (which
		// populates payflowTxnId/merchantOrderToken/merchantId/amount/currency on the
		// Kibana log for ACQ_AIRWALLEX_..._WEBHOOK_RES) reads `order` and `acqName` off
		// this return — the same shape Razorpay/PayGlocal's webhook() already provide.
		// Without them the fields were blank on every Airwallex webhook log line even
		// though merchant_order_id is present in the raw payload.
		it('returns order and acqName for log enrichment when the order is found', async () => {
			Order.findOne.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValue({ trans_id: 'TXN-1', merchant: { mid: 'MID-1' } }),
			});
			const rawBody = JSON.stringify({
				data: { object: { id: 'int_1', status: 'SUCCEEDED', merchant_order_id: 'MORD-1' } },
			});
			const timestamp = '1700000000';
			const signature = crypto
				.createHmac('sha256', credential.WEBHOOK_SECRET)
				.update(`${timestamp}${rawBody}`)
				.digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-timestamp': timestamp, 'x-signature': signature }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.acqName).toBe('AIRWALLEX_NSL');
			expect(res.order).toMatchObject({ trans_id: 'TXN-1' });
			expect(res.transaction_id).toBe('TXN-1');
		});

		it('falls back to merchant_order_id for transaction_id when no order matches', async () => {
			const rawBody = JSON.stringify({
				data: { object: { id: 'int_1', status: 'SUCCEEDED', merchant_order_id: 'MORD-1' } },
			});
			const timestamp = '1700000000';
			const signature = crypto
				.createHmac('sha256', credential.WEBHOOK_SECRET)
				.update(`${timestamp}${rawBody}`)
				.digest('hex');

			const res = await client.webhook(
				reqId,
				{ headers: { 'x-timestamp': timestamp, 'x-signature': signature }, rawBody, body: JSON.parse(rawBody) },
				credential
			);

			expect(res.order).toBeNull();
			expect(res.transaction_id).toBe('MORD-1');
		});
	});
});
