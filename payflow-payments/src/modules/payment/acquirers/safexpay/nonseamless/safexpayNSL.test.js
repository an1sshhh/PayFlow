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
jest.mock('../../../../../modules/payment/types.js', () => ({
	viewTypes: {
		POST_FORM: 'post_form',
		RENDER: 'render',
		REDIRECT: 'redirect',
	},
}));

jest.mock('../../../../../shared/utils/logger.js', () => {
	const logger = {
		info: jest.fn(),
		error: jest.fn(),
		warn: jest.fn(),
		debug: jest.fn(),
		child: jest.fn(function () {
			return this;
		}),
	};
	return {
		AppLogger: function () {
			return logger;
		},
		getLogger: () => logger,
	};
});

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
	create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));

const mockEncrypt = jest.fn((val) => `ENCRYPTED(${String(val)})`);
const mockDecrypt = jest.fn((val) => String(val)); // will be overridden per-test as needed
jest.mock('../../../../../shared/utils/index.js', () => ({
	encrypt: (v) => mockEncrypt(v),
	decrypt: (v) => mockDecrypt(v),
}));

// Stable appUrl
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

const { SafexpayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

describe('SafexpayNonSeamlessClient (NSL)', () => {
	let client;

	const credential = {
		MERCHANT_KEY: 'mk_test_123',
		MERCHANT_ID: 'me_test_456',
		AGGREGATOR_ID: 'ag_test_789',
		QR_URL: 'https://safexpay.example/hosted',
		STATUS_URL: 'https://safexpay.example/status',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TX-999',
		amount: 123.45,
		curr_code: 'inr',
	};

	beforeAll(() => {
		// Some code paths log via console.orderlog; ensure it exists
		// eslint-disable-next-line no-console
		console.orderlog = jest.fn();
	});

	beforeEach(() => {
		client = new SafexpayNonSeamlessClient();
		jest.clearAllMocks();
	});

	// -----------------------------
	// createOrder
	// -----------------------------
	describe('createOrder', () => {
		it('returns POST_FORM with encrypted fields and correct action_url', async () => {
			const res = await client.createOrder('REQ1', order, null, credential);

			// encrypt() should have been called at least twice (values + hash)
			expect(mockEncrypt).toHaveBeenCalled();

			// Response shape
			expect(res.success).toBe(true);
			expect(res.type).toBe('post_form'); // viewTypes.POST_FORM
			expect(res.action_url).toBe(credential.QR_URL);
			expect(res.acquirer_type).toMatch(/safexpay/i);

			// Form contains me_id and encrypted artifacts
			expect(res.form).toEqual(
				expect.objectContaining({
					me_id: credential.MERCHANT_ID,
					merchant_request: expect.stringMatching(/^ENCRYPTED\(.+\)$/),
					hash: expect.stringMatching(/^ENCRYPTED\(.+\)$/),
				})
			);

			// optional order logging
			// eslint-disable-next-line no-console
			expect(console.orderlog).toHaveBeenCalled();
		});

		it('returns error render when encryption throws', async () => {
			// Make encrypt throw
			mockEncrypt.mockImplementationOnce(() => {
				throw new Error('encrypt failed');
			});

			const res = await client.createOrder('REQ2', order, null, credential);

			expect(res.success).toBe(false);
			expect(res.message).toBe('encrypt failed');
			expect(res.render_type).toBe('render');
			expect(res.render_data).toEqual(
				expect.objectContaining({
					view_name: 'error',
					errormsg: 'Create Order Failed.',
				})
			);
		});

		it('classifies createOrder exceptions as OUR_END: flat fields on return + direct failure_reason write', async () => {
			mockEncrypt.mockImplementationOnce(() => {
				throw new Error('encrypt failed');
			});

			const res = await client.createOrder('REQ2B', order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('encrypt failed');
			expect(res.failure_step).toBe('CREATE_ORDER');

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'encrypt failed',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});
	});

	// -----------------------------
	// statusCheck
	// -----------------------------
	describe('statusCheck', () => {
		it('returns success=true with parsed fields when decrypt→JSON works', async () => {
			// axios returns some opaque encrypted payload
			axios.post.mockResolvedValueOnce({ data: 'opaque-status-payload' });

			// decrypt returns JSON string Safexpay would send
			mockDecrypt.mockImplementationOnce(() =>
				JSON.stringify({
					txn_response: {
						status: 'SUCCESS',
						pg_ref: 'PG123',
						order_no: order.trans_id,
						res_message: 'Approved',
					},
				})
			);

			const res = await client.statusCheck('REQ3', order, credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential.STATUS_URL,
				expect.objectContaining({
					ag_id: credential.AGGREGATOR_ID,
					me_id: credential.MERCHANT_ID,
					order_no: expect.stringMatching(/^ENCRYPTED\(.+\)$/), // encrypted trans_id
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({
						reqId: 'REQ3',
						name: expect.any(String),
					}),
				})
			);

			expect(res).toEqual({
				success: true,
				status_code: 'SUCCESS',
				payment_ref: 'PG123',
				payment_id: order.trans_id,
				message: 'Approved',
				raw_response: expect.any(Object),
			});
		});

		it('returns parse error when decrypt gives invalid JSON', async () => {
			axios.post.mockResolvedValueOnce({ data: 'opaque' });
			mockDecrypt.mockImplementationOnce(() => 'not-json');

			const res = await client.statusCheck('REQ4', order, credential);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Failed to parse Safexpay status response');
			expect(res.raw_response).toBe('opaque');
		});

		it('returns error object on axios failure with message/response', async () => {
			const error = new Error('Status down');
			error.response = { data: { reason: 'maintenance' } };
			axios.post.mockRejectedValueOnce(error);

			const res = await client.statusCheck('REQ5', order, credential);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Status down');
			expect(res.raw_response).toEqual({ reason: 'maintenance' });
		});
	});

	// -----------------------------
	// statusCheck failure classification (failure_reason rollout)
	// -----------------------------
	describe('statusCheck failure classification', () => {
		const mockStatusResponse = (txn_response) => {
			axios.post.mockResolvedValueOnce({ data: 'opaque-status-payload' });
			mockDecrypt.mockImplementationOnce(() => JSON.stringify({ txn_response }));
		};

		it('emits ACQUIRER failure fields and writes failure_reason directly on a Failed status', async () => {
			mockStatusResponse({
				status: 'Failed',
				pg_ref: 'PG124',
				order_no: order.trans_id,
				res_code: '05',
				res_message: 'Do not honour',
			});

			const res = await client.statusCheck('REQ6', order, credential);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('Failed');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('05');
			expect(res.failure_message).toBe('Do not honour');
			expect(res.failure_step).toBe('AUTHORIZATION');

			// Safexpay statusCheck has no `data` envelope, so the client persists
			// failure_reason itself.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '05',
						message: 'Do not honour',
						step: 'AUTHORIZATION',
						raw: expect.objectContaining({ status: 'Failed', res_code: '05' }),
					}),
				})
			);
		});

		it('backfills the message from the shared ISO 8583 map when res_message is absent', async () => {
			mockStatusResponse({
				status: 'FAILED',
				pg_ref: 'PG125',
				order_no: order.trans_id,
				res_code: '51',
			});

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('51');
			expect(res.failure_message).toMatch(/insufficient funds/i);
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies customer cancellation as USER', async () => {
			mockStatusResponse({
				status: 'Cancelled',
				pg_ref: 'PG126',
				order_no: order.trans_id,
				res_message: 'Transaction cancelled by user',
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(res.failure_source).toBe('USER');
			expect(res.failure_message).toBe('Transaction cancelled by user');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({ source: 'USER' }),
				})
			);
		});

		it('sets step 3DS for authentication-related declines', async () => {
			mockStatusResponse({
				status: 'Failed',
				pg_ref: 'PG127',
				order_no: order.trans_id,
				res_code: 'T0',
				res_message: '3DS authentication failed',
			});

			const res = await client.statusCheck('REQ9', order, credential);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('T0');
			expect(res.failure_step).toBe('3DS');
		});

		it('emits no failure fields and writes nothing on a Pending status', async () => {
			mockStatusResponse({
				status: 'Pending',
				pg_ref: 'PG128',
				order_no: order.trans_id,
				res_message: 'Transaction pending',
			});

			const res = await client.statusCheck('REQ10', order, credential);

			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_code).toBeUndefined();
			expect(res.failure_message).toBeUndefined();
			expect(res.failure_step).toBeUndefined();
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('emits OUR_END flat fields when the decrypted response cannot be parsed', async () => {
			axios.post.mockResolvedValueOnce({ data: 'opaque' });
			mockDecrypt.mockImplementationOnce(() => 'not-json');

			const res = await client.statusCheck('REQ11', order, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('STATUS_PARSE_ERROR');
			expect(res.failure_step).toBe('STATUS_CHECK');
		});

		it('emits OUR_END flat fields on network/axios exceptions', async () => {
			const error = new Error('Status down');
			axios.post.mockRejectedValueOnce(error);

			const res = await client.statusCheck('REQ12', order, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(res.failure_message).toBe('Status down');
			expect(res.failure_step).toBe('STATUS_CHECK');
		});
	});
});
