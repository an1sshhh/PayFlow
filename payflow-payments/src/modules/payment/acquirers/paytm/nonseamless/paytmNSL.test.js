// src/modules/payment/acquirers/paytm/nonseamless/paytmNSL.test.js

// ---- Mocks must be declared before requiring the SUT ----
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

// axios mock with factory so real module never loads
jest.mock('../../../../../shared/axios/axiosLogger.js', () => {
	const mock = {
		post: jest.fn(),
		get: jest.fn(),
		put: jest.fn(),
		delete: jest.fn(),
		create: jest.fn(function () {
			return mock;
		}),
		interceptors: {
			request: { use: jest.fn() },
			response: { use: jest.fn() },
		},
	};
	return mock;
});

// Safety net for AppLogger chain
jest.mock('../../../../../shared/loggers/AppLogger.js', () => {
	return jest.fn().mockImplementation(() => ({
		info: jest.fn(),
		error: jest.fn(),
		warn: jest.fn(),
		debug: jest.fn(),
		child: jest.fn(() => ({
			info: jest.fn(),
			error: jest.fn(),
			warn: jest.fn(),
			debug: jest.fn(),
		})),
	}));
});

// ---- QRCode: allow 2 or 3 args (data, [opts], cb)
jest.mock('qrcode', () => ({
	toDataURL: jest.fn((...args) => {
		const cb = args[args.length - 1];
		if (typeof cb === 'function') {
			cb(null, 'data:image/png;base64,AAA');
		}
	}),
}));

jest.mock('../paytm_helper/checksum.js', () => ({
	genchecksum: jest.fn(),
	verifychecksum: jest.fn(),
}));
jest.mock('../paytm_helper/PaytmChecksum.js', () => ({
	generateSignature: jest.fn(),
}));

// Order model mock — the client persists failure_reason directly on createOrder failures
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

// ---- Imports (after mocks) ----
const QRCode = require('qrcode');

const { PaytmNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { Steps } = require('../../acqNames.js');
const paytmChecksum = require('../paytm_helper/checksum.js');
const PaytmChecksum = require('../paytm_helper/PaytmChecksum.js');

describe('PaytmNonSeamlessClient (NSL)', () => {
	let client;

	const credential = {
		MID: 'MID123',
		SECRET_KEY: 'SECRET',
		// createOrder uses as-is; statusCheck uses order.acquirer_info.API_HOST (without scheme)
		API_HOST: 'https://securegw.paytm.in',
	};

	const order = {
		_id: 'OID123',
		trans_id: 'T001',
		amount: 123.45,
		customer_first_name: 'Alice',
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
		status: 'PENDING',
		payment_method_details: 'CC',
		acquirer_info: {
			MID: 'MID123',
			SECRET_KEY: 'SECRET',
			API_HOST: 'securegw.paytm.in', // no scheme here
		},
	};

	beforeEach(() => {
		client = new PaytmNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('returns POST_FORM with hash payload on success', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(null, 'CHK123'));

			const res = await client.createOrder(order, null, credential);

			expect(paytmChecksum.genchecksum).toHaveBeenCalledTimes(1);
			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					step: Steps.createOrder,
					stepStatus: StepStatus.SUCCESS,
					type: 'POST_FORM',
					action_url: `${credential.API_HOST}/theia/processTransaction`,
					form: expect.objectContaining({
						MID: credential.MID,
						ORDER_ID: order.trans_id,
						CHECKSUMHASH: 'CHK123',
					}),
				})
			);
		});

		it('fails when checksum generation throws', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(new Error('boom')));

			const res = await client.createOrder(order, null, credential);

			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.message).toMatch(/Failed to generate order hash/i);
		});

		it('handles unexpected error path', async () => {
			const spy = jest.spyOn(client, '_generateOrderHash').mockRejectedValue(new Error('weird'));
			const res = await client.createOrder(order, null, credential);
			expect(res.status).toBe(false);
			expect(res.message).toBe('weird');
			spy.mockRestore();
		});

		it('classifies hash-generation failure as OUR_END and persists failure_reason', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(new Error('boom')));

			const res = await client.createOrder(order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CHECKSUM_GENERATION_FAILED');
			expect(res.failure_message).toBe('Failed to generate order hash');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CHECKSUM_GENERATION_FAILED',
						message: 'Failed to generate order hash',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies an unexpected exception as OUR_END and persists failure_reason', async () => {
			const spy = jest.spyOn(client, '_generateOrderHash').mockRejectedValue(new Error('weird'));

			const res = await client.createOrder(order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('weird');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'weird',
						step: 'CREATE_ORDER',
					}),
				}
			);
			spy.mockRestore();
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('returns order snapshot when API_HOST missing', async () => {
			const orderNoHost = { ...order, acquirer_info: { MID: 'MID123', SECRET_KEY: 'SECRET' } };

			const res = await client.statusCheck(orderNoHost, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					step: Steps.statusCheck,
					stepStatus: StepStatus.SUCCESS,
					status_code: orderNoHost.status,
					payment_ref: orderNoHost._id,
					payment_type: orderNoHost.payment_method_details,
					payment_id: orderNoHost.trans_id,
				})
			);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('hits Paytm status API on success and maps fields', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(null, 'CS1'));

			const apiResult = {
				STATUS: 'TXN_SUCCESS',
				ORDERID: 'T001',
				PAYMENTMODE: 'UPI',
				TXNID: 'PTM123',
				RESPMSG: 'Txn success',
			};
			axios.post.mockResolvedValueOnce({ data: apiResult });

			const res = await client.statusCheck(order, credential);

			expect(paytmChecksum.genchecksum).toHaveBeenCalledTimes(1);
			expect(axios.post).toHaveBeenCalledWith(
				'https://securegw.paytm.in/merchant-status/getTxnStatus',
				expect.stringMatching(/^JsonData=/),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				})
			);
			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					step: Steps.statusCheck,
					stepStatus: StepStatus.SUCCESS,
					status_code: 'TXN_SUCCESS',
					payment_ref: 'T001',
					payment_type: 'UPI',
					payment_id: 'PTM123',
					message: 'Txn success',
					raw_response: apiResult,
				})
			);
		});

		// NOTE: the implementation's catch falls back to the order snapshot on any
		// checksum/API failure (it never returns a FAILED step) — assert that.
		it('falls back to order snapshot when checksum generation fails', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(new Error('nope')));

			const res = await client.statusCheck(order, credential);

			expect(res.status).toBe(true);
			expect(res.step).toBe(Steps.statusCheck);
			expect(res.stepStatus).toBe(StepStatus.SUCCESS);
			expect(res.status_code).toBe(order.status);
			expect(res.payment_ref).toBe(order._id);
			expect(axios.post).not.toHaveBeenCalled();
			// No acquirer data — no failure classification on the fallback path
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_code).toBeUndefined();
		});

		it('classifies TXN_FAILURE as ACQUIRER with RESPCODE/RESPMSG', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(null, 'CS1'));
			axios.post.mockResolvedValueOnce({
				data: {
					STATUS: 'TXN_FAILURE',
					ORDERID: 'T001',
					PAYMENTMODE: 'CC',
					TXNID: 'PTM124',
					RESPCODE: '227',
					RESPMSG: 'Your payment has been declined by your bank',
					BANKTXNID: '',
				},
			});

			const res = await client.statusCheck(order, credential);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('TXN_FAILURE');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('227');
			expect(res.failure_message).toBe('Your payment has been declined by your bank');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a customer cancellation (RESPCODE 141 / cancel text) as USER', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(null, 'CS1'));
			axios.post.mockResolvedValueOnce({
				data: {
					STATUS: 'TXN_FAILURE',
					ORDERID: 'T001',
					TXNID: 'PTM125',
					RESPCODE: '141',
					RESPMSG: 'Transaction cancelled by user',
				},
			});

			const res = await client.statusCheck(order, credential);

			expect(res.failure_source).toBe('USER');
			expect(res.failure_code).toBe('141');
			expect(res.failure_message).toBe('Transaction cancelled by user');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies an authentication/OTP failure with step 3DS', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(null, 'CS1'));
			axios.post.mockResolvedValueOnce({
				data: {
					STATUS: 'TXN_FAILURE',
					ORDERID: 'T001',
					TXNID: 'PTM126',
					RESPCODE: '810',
					RESPMSG: 'OTP validation failed',
				},
			});

			const res = await client.statusCheck(order, credential);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('810');
			expect(res.failure_message).toBe('OTP validation failed');
			expect(res.failure_step).toBe('3DS');
		});

		it('emits no failure_* fields for TXN_SUCCESS', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(null, 'CS1'));
			axios.post.mockResolvedValueOnce({
				data: { STATUS: 'TXN_SUCCESS', ORDERID: 'T001', TXNID: 'PTM123', RESPCODE: '01', RESPMSG: 'Txn success' },
			});

			const res = await client.statusCheck(order, credential);

			expect(res.status_code).toBe('TXN_SUCCESS');
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_code).toBeUndefined();
			expect(res.failure_message).toBeUndefined();
			expect(res.failure_step).toBeUndefined();
		});

		it('falls back to order snapshot when API call errors', async () => {
			paytmChecksum.genchecksum.mockImplementation((params, salt, cb) => cb(null, 'CS1'));
			axios.post.mockRejectedValueOnce(new Error('gateway down'));

			const res = await client.statusCheck(order, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					step: Steps.statusCheck,
					stepStatus: StepStatus.SUCCESS,
					status_code: order.status,
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: order.trans_id,
				})
			);
		});
	});

	// ---------- webhook ----------
	describe('webhook', () => {
		const hook = { ORDERID: 'T001', STATUS: 'TXN_SUCCESS', CHECKSUMHASH: 'sig' };

		it('returns success when signature is valid', async () => {
			paytmChecksum.verifychecksum.mockReturnValue(true);

			const res = await client.webhook(hook, credential);

			expect(paytmChecksum.verifychecksum).toHaveBeenCalledWith(hook, credential.SECRET_KEY, 'sig');
			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					step: Steps.webhook,
					stepStatus: StepStatus.SUCCESS,
					data: hook,
					raw_response: hook,
				})
			);
		});

		it('returns failed when signature invalid', async () => {
			paytmChecksum.verifychecksum.mockReturnValue(false);

			const res = await client.webhook(hook, credential);

			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.webhook);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.message).toMatch(/Invalid webhook signature/i);
		});
	});

	// ---------- createQRTransaction ----------
	describe('createQRTransaction', () => {
		const qrOkResponse = {
			body: {
				resultInfo: { resultStatus: 'SUCCESS' },
				qrData: 'upi://pay?pa=aaa@paytm&am=123.45&tn=T001',
			},
		};

		beforeEach(() => {
			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
		});

		it('returns failed when Paytm API says failure', async () => {
			const failResponse = { body: { resultInfo: { resultStatus: 'FAILURE', resultMsg: 'Bad req' } } };
			axios.post.mockResolvedValueOnce({ data: failResponse });

			const res = await client.createQRTransaction(order, null, credential);

			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.message).toMatch(/QR generation failed/i);
			expect(res.raw_response).toEqual({ status: false, data: failResponse });
		});

		it('returns failed when QRCode generation throws', async () => {
			// Override the default success mock with a throwing one for this test
			axios.post.mockResolvedValueOnce({ data: qrOkResponse });
			QRCode.toDataURL.mockImplementationOnce((...args) => {
				const cb = args[args.length - 1];
				cb(new Error('img err'));
			});

			const res = await client.createQRTransaction(order, null, credential);

			expect(res.status).toBe(false);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.message).toMatch(/img err/i);
		});
	});
});
