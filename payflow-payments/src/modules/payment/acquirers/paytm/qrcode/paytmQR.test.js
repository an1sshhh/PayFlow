// ---- Mocks ----
jest.mock('qrcode', () => ({ toDataURL: jest.fn() }));
jest.mock('../paytm_helper/PaytmChecksum.js', () => ({
	generateSignature: jest.fn(),
}));

// Order model mock — the client persists failure_reason directly on createOrder failures
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

// Use a "mock*" variable name so Jest allows referencing it in factory
const mockDelegated = {
	statusCheck: jest.fn(),
	webhook: jest.fn(),
};
jest.mock('../nonseamless/index.js', () => {
	return {
		PaytmNonSeamlessClient: jest.fn().mockImplementation(() => mockDelegated),
	};
});

const requests = [];
jest.mock('https', () => {
	const { EventEmitter } = require('events');
	return {
		request: jest.fn((options, cb) => {
			// Create response emitter
			const res = new EventEmitter();
			res.setEncoding = jest.fn();

			// Create request emitter with helpers
			const req = new EventEmitter();
			req.write = jest.fn();
			req.end = jest.fn();
			req.__respond = (bodyString) => {
				res.emit('data', Buffer.from(bodyString));
				res.emit('end');
			};
			req.__error = (err) => {
				req.emit('error', err);
			};

			// Record it BEFORE invoking callback to avoid races
			requests.push({ options, req, res });

			// ✅ Call callback synchronously to ensure it’s available immediately
			cb(res);

			return req;
		}),
		__getRequests: () => requests,
		__reset: () => (requests.length = 0),
	};
});

const https = require('https');

const QRCode = require('qrcode');

const { PaytmQRCodeClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { Steps } = require('../../acqNames.js');
const PaytmChecksum = require('../paytm_helper/PaytmChecksum.js');

describe('PaytmQRCodeClient (QR)', () => {
	let client;
	const order = { _id: 'OID1', trans_id: 'T001', amount: 1000 };
	const credential = { MID: 'MID123', SECRET_KEY: 'SECRET', API_HOST: 'securegw-stage.paytm.in' };

	beforeAll(() => {
		// avoid TypeError from console.orderlog used by code
		// eslint-disable-next-line no-console
		console.orderlog = console.orderlog || (() => {});
	});

	beforeEach(() => {
		client = new PaytmQRCodeClient();
		jest.clearAllMocks();
		https.__reset && https.__reset(); //NOSONAR
		mockDelegated.statusCheck.mockReset();
		mockDelegated.webhook.mockReset();
	});

	// ---- Async helpers ----
	const tick = () => new Promise((r) => setImmediate(r));

	async function waitForHttpsRequest(maxSpins = 50) {
		// spin the microtask queue until https.request has been called
		while (https.__getRequests().length === 0 && maxSpins-- > 0) {
			await tick();
		}
		if (https.__getRequests().length === 0) {
			throw new Error('No https request was created');
		}
	}

	function respondWith(jsonObj) {
		const list = https.__getRequests();
		list[list.length - 1].req.__respond(JSON.stringify(jsonObj));
	}

	// Match production shape: result.body.qrData
	const makeSuccessQRJson = (qrData = 'upi://pay?pa=abc@upi&am=1000.00') => ({
		body: {
			resultInfo: { resultStatus: 'SUCCESS' },
			qrData,
		},
	});

	const makeFailQRJson = () => ({
		body: {
			resultInfo: { resultStatus: 'FAILED', resultMsg: 'Something went wrong' },
		},
	});

	describe('createOrder', () => {
		it('returns QR_REDIRECT + dataURL when Paytm API and QRCode succeed', async () => {
			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
			QRCode.toDataURL.mockImplementation((data, cb) => cb(null, 'data:image/png;base64,AAA'));

			const promise = client.createOrder(order, null, credential);
			await waitForHttpsRequest();
			respondWith(makeSuccessQRJson('UPI_QR_STRING'));

			const res = await promise;

			expect(res.status).toBe(true);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.SUCCESS);
			expect(res.type).toBe('QR_REDIRECT');
			expect(res.form).toEqual(expect.objectContaining({ src: 'data:image/png;base64,AAA', id: order.trans_id }));

			// signature input sanity checks
			expect(PaytmChecksum.generateSignature).toHaveBeenCalledTimes(1);
			const sigArg = PaytmChecksum.generateSignature.mock.calls[0][0];
			expect(sigArg).toContain(`"mid":"${credential.MID}"`);
			expect(sigArg).toContain(`"orderId":"${order.trans_id}"`);
			expect(sigArg).toContain(`"amount":"${Number(order.amount).toFixed(2)}"`);

			const { options } = https.__getRequests()[0];
			expect(options.hostname).toBe(credential.API_HOST);
			expect(options.path).toBe('/paymentservices/qr/create');
			expect(options.method).toBe('POST');
			expect(options.headers['Content-Type']).toBe('application/json');
			expect(options.headers['Content-Length']).toBeDefined();
		});

		it('still succeeds but returns form with error when QRCode generation fails', async () => {
			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
			QRCode.toDataURL.mockImplementation((data, cb) => cb(new Error('QR fail')));

			const promise = client.createOrder(order, null, credential);
			await waitForHttpsRequest();
			respondWith(makeSuccessQRJson('UPI_QR_STRING'));

			const res = await promise;
			expect(res.status).toBe(true);
			expect(res.type).toBe('QR_REDIRECT');
			expect(res.form).toEqual(expect.objectContaining({ error: 'QR fail' }));
		});

		it('returns failure when Paytm API returns FAILED resultStatus', async () => {
			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
			QRCode.toDataURL.mockImplementation((data, cb) => cb(null, 'data:image/png;base64,AAA'));

			const promise = client.createOrder(order, null, credential);
			await waitForHttpsRequest();
			respondWith(makeFailQRJson());

			const res = await promise;
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.message).toMatch(/QR generation failed/i);
			expect(res.raw_response).toEqual(expect.objectContaining({ status: false }));
		});

		it('returns failure when Paytm API responds with invalid JSON', async () => {
			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
			QRCode.toDataURL.mockImplementation((data, cb) => cb(null, 'data:image/png;base64,AAA'));

			const promise = client.createOrder(order, null, credential);
			await waitForHttpsRequest();
			const list = https.__getRequests();
			list[list.length - 1].req.__respond('this is not json');

			const res = await promise;
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.raw_response).toEqual(expect.objectContaining({ status: false, error: 'Invalid response format' }));
		});

		it('handles signature generation failure (maps to generic QR failure)', async () => {
			PaytmChecksum.generateSignature.mockRejectedValue(new Error('sig fail'));
			QRCode.toDataURL.mockImplementation((data, cb) => cb(null, 'data:image/png;base64,AAA'));

			const res = await client.createOrder(order, null, credential);
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			// Code returns generic message, not the inner "sig fail"
			expect(res.message).toMatch(/QR generation failed/);
		});

		it('classifies a Paytm QR rejection (resultInfo present) as ACQUIRER and persists failure_reason', async () => {
			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
			QRCode.toDataURL.mockImplementation((data, cb) => cb(null, 'data:image/png;base64,AAA'));

			const promise = client.createOrder(order, null, credential);
			await waitForHttpsRequest();
			respondWith({
				body: {
					resultInfo: { resultStatus: 'FAILURE', resultCode: 'QR_1001', resultMsg: 'Invalid merchant details' },
				},
			});

			const res = await promise;
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('QR_1001');
			expect(res.failure_message).toBe('Invalid merchant details');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'QR_1001',
						message: 'Invalid merchant details',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a network/parse failure (no acquirer body) as OUR_END', async () => {
			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
			QRCode.toDataURL.mockImplementation((data, cb) => cb(null, 'data:image/png;base64,AAA'));

			const promise = client.createOrder(order, null, credential);
			await waitForHttpsRequest();
			const list = https.__getRequests();
			list[list.length - 1].req.__respond('this is not json');

			const res = await promise;
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('QR_CREATE_FAILED');
			expect(res.failure_message).toBe('Invalid response format');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});
	});

	describe('statusCheck', () => {
		it('returns TXN_FAILURE timeout response when args.req.query.timeout === "true"', async () => {
			const res = await client.statusCheck(order, credential, { req: { query: { timeout: 'true' } } });
			expect(res.status).toBe(true);
			expect(res.step).toBe(Steps.statusCheck);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.status_code).toBe('TXN_FAILURE');
			expect(res.amount).toBe(order.amount.toFixed(2));
			expect(res.payment_ref).toBe(order.trans_id);
			expect(typeof res.payment_id).toBe('number');
			expect(res.message).toBe('Timeout');
			// Timeout is a terminal failure caused by the customer not completing payment
			expect(res.failure_source).toBe('USER');
			expect(res.failure_code).toBe('TIMEOUT');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('delegates to NonSeamless statusCheck when not timeout', async () => {
			mockDelegated.statusCheck.mockResolvedValueOnce({ delegated: 'status-ok' });
			const res = await client.statusCheck(order, credential);
			expect(mockDelegated.statusCheck).toHaveBeenCalledTimes(1);
			expect(res).toEqual({ delegated: 'status-ok' });
		});

		it('returns failed when delegated statusCheck throws', async () => {
			mockDelegated.statusCheck.mockRejectedValueOnce(new Error('nsl fail'));
			const res = await client.statusCheck(order, credential);
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.statusCheck);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.message).toBe('nsl fail');
		});
	});

	describe('webhook', () => {
		const hook = { some: 'payload' };

		it('delegates to NonSeamless webhook', async () => {
			mockDelegated.webhook.mockResolvedValueOnce({ delegated: 'webhook-ok' });
			const res = await client.webhook(hook, credential);
			expect(mockDelegated.webhook).toHaveBeenCalledWith(hook, credential);
			expect(res).toEqual({ delegated: 'webhook-ok' });
		});

		it('returns failed when delegated webhook throws', async () => {
			mockDelegated.webhook.mockRejectedValueOnce(new Error('webhook fail'));
			const res = await client.webhook(hook, credential);
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.webhook);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.message).toBe('webhook fail');
		});
	});
});
