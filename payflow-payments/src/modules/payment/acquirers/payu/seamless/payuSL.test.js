// ************ HOISTED MOCKS ************
jest.mock('../../../../../shared/loggers/AppLogger.js', () => {
	return class AppLogger {
		info() {
			console.log('[AppLogger info]');
		}
		warn() {
			console.log('[AppLogger warn]');
		}
		error() {
			console.log('[AppLogger error]');
		}
		debug() {
			console.log('[AppLogger debug]');
		}
	};
});

jest.mock('../../../../../shared/utils/logger.js', () => ({
	AppLogger: class {
		info() {
			console.log('[AppLogger info]');
		}
		warn() {
			console.log('[AppLogger warn]');
		}
		error() {
			console.log('[AppLogger error]');
		}
		debug() {
			console.log('[AppLogger debug]');
		}
	},
}));

jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../../types.js', () => ({
	viewTypes: { RENDER: 'render', REDIRECT: 'redirect' },
}));

jest.mock('../../acqNames.js', () => ({
	AcqName: { payu: 'payu' },
	Type: { seamless: 'seamless', nonseamless: 'nonseamless' },
	Steps: { createOrder: 'createOrder', statusCheck: 'statusCheck', refund: 'refund' },
}));

jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: (amt) => amt,
}));

jest.mock('../../IAcquirerClient.js', () => {
	return class IAcquirerClient {}; //NOSONAR
});

// One single robust axios mock that both the test and SUT share
jest.mock('../../../../../shared/axios/axiosLogger.js', () => {
	// Create a self-consistent mock axios instance
	const mock = {
		post: jest.fn(),
		get: jest.fn(),
		put: jest.fn(),
		delete: jest.fn(),
		create: jest.fn(), // will be set to return the same mock
		interceptors: {
			request: { use: jest.fn(), eject: jest.fn() },
			response: { use: jest.fn(), eject: jest.fn() },
		},
	};
	mock.create.mockReturnValue(mock);
	return mock;
});

// ************ REQUIRE AFTER MOCKS ************
const { PayUSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

// (optional) help Jest close pending handles if something sneaks in
afterEach(() => {
	jest.clearAllMocks();
	jest.resetModules(); // ensures no accidental module caching between tests
});

describe('PayUSeamlessClient (SL) — isolated', () => {
	let client;

	const credential = {
		MID: 'MID123',
		SALT: 'SALT456',
		PAYMENT_URL: 'https://secure.payu.in/_payment',
		STATUS_URL: 'https://info.payu.in/merchant/postservice.php?form=2',
	};

	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TX-999',
		amount: 123.45,
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_email: 'ada@example.com',
		customer_mobile: '9999999999',
		merchant_info: {
			services: {
				banks: { methods: { HDFC: { mopcode: 'HDFC-NB' } } },
				wallets: { methods: { PAYTM: { mopcode: 'PTM-WAL' } } },
			},
		},
		payment_method_details: {},
	};

	beforeEach(() => {
		client = new PayUSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		test('UPI flow builds POST form with hash', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi: { vpa: 'test@upi' } },
			};

			const res = await client.createOrder('REQ1', order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.type).toBe('post_form');
			expect(res.action_url).toBe(credential.PAYMENT_URL);
			expect(res.method).toBe('post');
			expect(res.form).toEqual(
				expect.objectContaining({
					key: credential.MID,
					txnid: order.trans_id,
					amount: Number(order.amount),
					productinfo: order.customer_first_name,
					firstname: order.customer_first_name,
					email: order.customer_email,
					lastname: order.customer_last_name,
					phone: order.customer_mobile,
					pg: 'UPI',
					bankcode: 'UPI',
					vpa: 'test@upi',
					hash: expect.any(String),
				})
			);
			expect(res.form.hash.length).toBe(128);
		});

		test('NETBANKING maps bankcode from merchant_info', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'NETBANKING', bank_code: 'HDFC' },
			};

			const res = await client.createOrder('REQ1', order, null, credential);
			expect(res.success).toBe(true);
			expect(res.form).toEqual(
				expect.objectContaining({
					pg: 'NB',
					bankcode: 'HDFC-NB',
					hash: expect.any(String),
				})
			);
		});

		test('Wallet (WL) maps bankcode from merchant_info', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'WL', bank_code: 'PAYTM' },
			};

			const res = await client.createOrder('REQ1', order, null, credential);
			expect(res.success).toBe(true);
			expect(res.form).toEqual(
				expect.objectContaining({
					pg: 'CASH',
					bankcode: 'PTM-WAL',
					hash: expect.any(String),
				})
			);
		});

		test('exception persists OUR_END failure_reason at CREATE_ORDER and returns error render', async () => {
			// NETBANKING with missing merchant_info triggers a TypeError inside createOrder
			const order = {
				...baseOrder,
				merchant_info: undefined,
				payment_method_details: { type: 'NETBANKING', bank_code: 'HDFC' },
			};

			const res = await client.createOrder('REQ1', order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: expect.any(String),
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		test('refundCheck=true with refunds returns latest refund info', async () => {
			const order = { ...baseOrder, refundCheck: true };

			axios.post.mockResolvedValue({
				data: {
					msg: 'OK',
					'Refund Details': {
						A: [{ RequestID: 'RID1', Status: 'success', RefundToken: 'RT-1', PaymentGateway: 'PAYU' }],
						B: [{ RequestID: 'RID2', Status: 'SUCCESS', RefundToken: 'RT-2', PaymentGateway: 'PAYU' }],
					},
				},
			});

			const res = await client.statusCheck('REQ2', order, credential);

			expect(axios.post).toHaveBeenCalledTimes(1);
			expect(res.success).toBe(true);
			expect(res.data.payment_type).toBe('refund');
			expect(res.data.payment_id).toBe('RID2');
			expect(res.data.status).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.acquirer_transaction_id).toBe('RT-2');
			expect(res.data.refund_details.length).toBe(2);
		});

		test('refundCheck=true with NO refunds returns NO_REFUNDS', async () => {
			const order = { ...baseOrder, refundCheck: true };

			axios.post.mockResolvedValue({ data: { msg: 'OK', 'Refund Details': {} } });

			const res = await client.statusCheck('REQ2', order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status).toBe(false);
			expect(res.data.status_code).toBe('NO_REFUNDS');
			expect(res.data.acquirer_transaction_id).toBe(order.trans_id);
		});

		test('payment verification returns transaction details', async () => {
			const order = { ...baseOrder, refundCheck: false };

			axios.post.mockResolvedValue({
				data: {
					transaction_details: {
						[order.trans_id]: { unmappedstatus: 'captured', mihpayid: 'MP-123', mode: 'CC' },
					},
				},
			});

			const res = await client.statusCheck('REQ2', order, credential);
			expect(axios.post).toHaveBeenCalledTimes(1);
			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					kind: 'payment',
					status_code: 'captured',
					acquirer_transaction_id: 'MP-123',
					payment_method: 'CC',
					raw_response: expect.any(Object),
				})
			);
			// success never emits failure_* fields (generic layer clears on success)
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		test('failed payment emits ACQUIRER failure fields with PayU error code/message', async () => {
			const order = { ...baseOrder, refundCheck: false };

			axios.post.mockResolvedValue({
				data: {
					transaction_details: {
						[order.trans_id]: {
							status: 'failure',
							unmappedstatus: 'failed',
							mihpayid: 'MP-124',
							mode: 'CC',
							error_code: 'E1605',
							error_Message: 'Bank declined the transaction',
							field9: 'Failure at bank end',
						},
					},
				},
			});

			const res = await client.statusCheck('REQ2', order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('E1605');
			expect(res.data.failure_message).toBe('Bank declined the transaction');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		test('userCancelled payment emits USER failure fields', async () => {
			const order = { ...baseOrder, refundCheck: false };

			axios.post.mockResolvedValue({
				data: {
					transaction_details: {
						[order.trans_id]: {
							status: 'failure',
							unmappedstatus: 'userCancelled',
							mihpayid: 'MP-125',
							mode: 'UPI',
							field9: 'Transaction cancelled by user',
						},
					},
				},
			});

			const res = await client.statusCheck('REQ2', order, credential);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Transaction cancelled by user');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		test('3DS authentication failure sets failure_step 3DS', async () => {
			const order = { ...baseOrder, refundCheck: false };

			axios.post.mockResolvedValue({
				data: {
					transaction_details: {
						[order.trans_id]: {
							status: 'failure',
							unmappedstatus: 'failed',
							mihpayid: 'MP-126',
							mode: 'CC',
							error_code: 'E1602',
							error_Message: '3D Secure authentication failed',
						},
					},
				},
			});

			const res = await client.statusCheck('REQ2', order, credential);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		const order = { ...baseOrder, acquirer_transaction_id: 'MP-ACQ-1' };

		test('returns REFUND_PENDING when status=1 and error_code=102', async () => {
			axios.post.mockResolvedValue({
				data: { status: 1, error_code: 102, msg: 'Refund Request Queued', request_id: 'REQ-REF-1' },
			});

			const res = await client.refund('REQ3', order, credential, 50);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.message).toMatch(/queued/i);
			expect(res.refund_id).toBe('REQ-REF-1');
		});

		test('returns success when status=1 and processed immediately', async () => {
			axios.post.mockResolvedValue({ data: { status: 1, refund_txnid: 'R-TXN-1' } });

			const res = await client.refund('REQ3', order, credential, 75);
			expect(res.success).toBe(true);
			expect(res.message).toMatch(/success/i);
			expect(res.refund_id).toBe('R-TXN-1');
		});

		test('returns failure when status!=1', async () => {
			axios.post.mockResolvedValue({ data: { status: 0, msg: 'Some failure' } });

			const res = await client.refund('REQ3', order, credential, 10);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Some failure');
		});

		test('handles axios error with response', async () => {
			const err = new Error('Bad');
			err.response = { data: { reason: 'denied' } };
			axios.post.mockRejectedValue(err);

			const res = await client.refund('REQ3', order, credential, 10);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
			expect(res.raw_response).toEqual({ reason: 'denied' });
		});
	});

	// ---------- helpers ----------
	describe('helper methods', () => {
		test('generateRefundHash matches expected SHA512', async () => {
			const data = { command: 'cancel_refund_transaction', var1: 'MP-ACQ-1' };
			const hash = await client.generateRefundHash(data, credential);
			const crypto = require('crypto');
			const expected = crypto
				.createHash('sha512')
				.update(`${credential.MID}|${data.command}|${data.var1}|${credential.SALT}`)
				.digest('hex');
			expect(hash).toBe(expected);
		});

		test('getOrder returns data + hash', () => {
			const data = {
				key: credential.MID,
				txnid: 'T1',
				amount: 100,
				productinfo: 'Prod',
				firstname: 'Ada',
				email: 'ada@example.com',
			};
			const out = client.getOrder(data, credential);
			expect(out).toEqual(expect.objectContaining(data));
			expect(out.hash).toEqual(expect.any(String));
			expect(out.hash.length).toBe(128);
		});

		test('generateHash is deterministic', () => {
			const data = {
				txnid: 'TX-1',
				amount: 42,
				productinfo: 'PI',
				firstname: 'Ada',
				email: 'a@b.com',
			};
			const h1 = client.generateHash({ ...data }, credential);
			const h2 = client.generateHash({ ...data }, credential);
			expect(h1).toBe(h2);
			expect(h1.length).toBe(128);
		});
	});
});
