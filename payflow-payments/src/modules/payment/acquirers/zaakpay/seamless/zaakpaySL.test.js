// Order model is mocked (hoisted) so persistCreateOrderFailure never touches mongoose.
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

beforeAll(() => {
	jest.resetModules();

	// Silence/neutralize AppLogger chain loaded by axiosLogger.js
	jest.doMock('../../../../../shared/loggers/AppLogger.js', () => {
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
	jest.doMock('../../../../../shared/utils/logger.js', () => ({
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

	// Mock axios logger as a fully controlled mock
	jest.doMock('../../../../../shared/axios/axiosLogger.js', () => {
		const mockAxios = {};
		mockAxios.post = jest.fn();
		mockAxios.get = jest.fn();
		mockAxios.put = jest.fn();
		mockAxios.delete = jest.fn();
		mockAxios.create = jest.fn(() => mockAxios);
		return mockAxios;
	});

	// Normalize viewTypes used by SUT
	jest.doMock('../../../types.js', () => ({
		viewTypes: { RENDER: 'render', REDIRECT: 'redirect' },
	}));

	// Constants used only for axios metadata — keep minimal
	jest.doMock('../../acqNames.js', () => ({
		AcqName: { zaakpay: 'zaakpay' },
		Type: { seamless: 'seamless' },
		Steps: { createOrder: 'createOrder' },
	}));

	// Base class stub
	jest.doMock('../../IAcquirerClient.js', () => {
		return class IAcquirerClient {}; //NOSONAR
	});
	jest.doMock(
		'../../../../../shared/loggers/AppLogger.js',
		() =>
			class {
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
			}
	);
	jest.doMock('../../../../../shared/utils/logger.js', () => ({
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
});

// Now it's safe to import the SUT and mocks
const { ZaakpaySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

describe('ZaakpaySeamlessClient (SL)', () => {
	let client;

	const credential = {
		IDENTIFIER: 'ZKP-MID-1',
		SECRET_KEY: 'SK-SECRET',
		ORDER_URL: 'https://api.zaakpay.example/order',
	};

	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TXN-123',
		amount: 123.45,
		curr_code: 'inr',
		desc: 'Blue widget',
		customer_email: 'ada@example.com',
		customer_mobile: '9999999999',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		payment_method_details: {},
	};

	beforeEach(() => {
		client = new ZaakpaySeamlessClient();
		jest.clearAllMocks();
	});

	// -------- createOrder (UPI happy path) --------
	test('createOrder (UPI) builds payload, signs it, calls createOrderRequest, returns redirect', async () => {
		const order = {
			...baseOrder,
			payment_method_details: { type: 'UPI', upi: { vpa: 'test@upi' } },
		};

		const checksumSpy = jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK-HEX-123');
		const reqSpy = jest
			.spyOn(client, 'createOrderRequest')
			.mockResolvedValue({ transactionId: 'ZK-TXN-1', paymentUrl: 'https://pay.zaak/redirect' });

		const res = await client.createOrder('REQ1', order, null, credential);

		// Ensure we formed the right data (inspect what we passed to createOrderRequest)
		expect(reqSpy).toHaveBeenCalledTimes(1);
		const passedData = reqSpy.mock.calls[0][1];
		expect(passedData).toEqual(
			expect.objectContaining({
				merchantIdentifier: credential.IDENTIFIER,
				showMobile: true,
				mode: 0,
				returnUrl: expect.stringMatching(/\/core\/payment\/response\/OID-1$/),
				orderDetail: expect.objectContaining({
					orderId: order.trans_id,
					amount: Number(order.amount),
					currency: order.curr_code.toUpperCase(),
					productDescription: order.desc,
					email: order.customer_email,
				}),
				paymentInstrument: expect.objectContaining({
					paymentMode: 'UPI',
					netbanking: { bankid: 'test@upi' },
				}),
				debitorcredit: 'upi',
			})
		);

		// Checksum called on stringified payload
		expect(checksumSpy).toHaveBeenCalledWith(JSON.stringify(passedData), credential);
		expect(reqSpy).toHaveBeenCalledWith('REQ1', passedData, 'CHK-HEX-123', credential);

		// Response mapping
		expect(res.status).toBe(true);
		expect(res.type).toBe(viewTypes.REDIRECT);
		expect(res.acquirer_transaction_id).toBe('ZK-TXN-1');
		expect(res.action_url).toBe('https://pay.zaak/redirect');
		expect(res.raw_response).toEqual({ transactionId: 'ZK-TXN-1', paymentUrl: 'https://pay.zaak/redirect' });
	});

	// -------- createOrder: checksum failure --------
	test('createOrder returns render error when checksum generation fails', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
		jest.spyOn(client, 'generateChecksum').mockResolvedValue('');

		const res = await client.createOrder('REQ2', order, null, credential);

		expect(res.status).toBe(false);
		expect(res.type).toBe(viewTypes.RENDER);
		expect(res.render_data.view_name).toBe('error');
		expect(res.render_data.message).toMatch(/Checksum generation failed/i);
	});

	// -------- createOrder: createOrderRequest throws --------
	test('createOrder returns render error when createOrderRequest throws', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
		jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK');
		jest.spyOn(client, 'createOrderRequest').mockRejectedValue(new Error('gateway down'));

		const res = await client.createOrder('REQ3', order, null, credential);

		expect(res.status).toBe(false);
		expect(res.type).toBe(viewTypes.RENDER);
		expect(res.render_data.view_name).toBe('error');
		expect(res.render_data.message).toBe('gateway down');
	});

	// -------- createOrder: unsupported payment types --------
	test('createOrder NETBANKING returns "not implemented" render error', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'NETBANKING' } };
		const res = await client.createOrder('REQ4', order, null, credential);
		expect(res.status).toBe(false);
		expect(res.type).toBe(viewTypes.RENDER);
		expect(res.render_data.message).toMatch(/NETBANKING not implemented/i);
	});

	test('createOrder WL returns "not implemented" render error', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'WL' } };
		const res = await client.createOrder('REQ5', order, null, credential);
		expect(res.status).toBe(false);
		expect(res.type).toBe(viewTypes.RENDER);
		expect(res.render_data.message).toMatch(/WL not implemented/i);
	});

	test('createOrder unsupported type returns "Unsupported payment type"', async () => {
		const order = { ...baseOrder, payment_method_details: { type: 'CARD' } };
		const res = await client.createOrder('REQ6', order, null, credential);
		expect(res.status).toBe(false);
		expect(res.type).toBe(viewTypes.RENDER);
		expect(res.render_data.message).toMatch(/Unsupported payment type/i);
	});

	// -------- createOrder failure classification (failure_reason) --------
	describe('failure classification', () => {
		test('checksum failure persists OUR_END failure_reason and returns flat failure_* fields', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('');

			const res = await client.createOrder('REQ-F1', order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CHECKSUM_GENERATION_FAILED');
			expect(res.failure_message).toBe('Checksum generation failed');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CHECKSUM_GENERATION_FAILED',
						message: 'Checksum generation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		test('unsupported payment type persists OUR_END failure_reason with flat fields', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'NETBANKING' } };

			const res = await client.createOrder('REQ-F2', order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('UNSUPPORTED_PAYMENT_TYPE');
			expect(res.failure_message).toBe('NETBANKING not implemented');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'UNSUPPORTED_PAYMENT_TYPE',
						message: 'NETBANKING not implemented',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		test('immediate decline (responseCode != 100) persists ACQUIRER failure_reason, redirect flow unchanged', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi: { vpa: 'test@upi' } } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK');
			jest.spyOn(client, 'createOrderRequest').mockResolvedValue({
				responseCode: 184,
				responseDescription: 'Transaction declined by issuing bank',
				transactionId: 'ZK-TXN-F',
			});

			const res = await client.createOrder('REQ-F3', order, null, credential);

			// Existing flow is untouched — still a redirect return.
			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.REDIRECT);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '184',
						message: 'Transaction declined by issuing bank',
						step: 'CREATE_ORDER',
						raw: {
							responseCode: '184',
							responseDescription: 'Transaction declined by issuing bank',
						},
					}),
				}
			);
		});

		test('customer-cancelled decline is classified as USER', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK');
			jest.spyOn(client, 'createOrderRequest').mockResolvedValue({
				responseCode: '186',
				responseDescription: 'Transaction cancelled by user',
			});

			await client.createOrder('REQ-F4', order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'USER',
						code: '186',
						message: 'Transaction cancelled by user',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		test('authentication/OTP decline gets step 3DS', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK');
			jest.spyOn(client, 'createOrderRequest').mockResolvedValue({
				responseCode: '183',
				responseDescription: 'OTP authentication failed at bank',
			});

			await client.createOrder('REQ-F5', order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '183',
						message: 'OTP authentication failed at bank',
						step: '3DS',
					}),
				}
			);
		});

		test('success response (responseCode 100) does not write failure_reason', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK');
			jest.spyOn(client, 'createOrderRequest').mockResolvedValue({
				responseCode: '100',
				responseDescription: 'The transaction was completed successfully',
				transactionId: 'ZK-TXN-OK',
				paymentUrl: 'https://pay.zaak/redirect',
			});

			const res = await client.createOrder('REQ-F6', order, null, credential);

			expect(res.status).toBe(true);
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		test('exception with Zaakpay decline body is classified as ACQUIRER with flat fields', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK');
			const err = new Error('Request failed with status code 400');
			err.response = {
				status: 400,
				data: { responseCode: 105, responseDescription: 'Invalid merchant identifier' },
			};
			jest.spyOn(client, 'createOrderRequest').mockRejectedValue(err);

			const res = await client.createOrder('REQ-F7', order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('105');
			expect(res.failure_message).toBe('Invalid merchant identifier');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '105',
						message: 'Invalid merchant identifier',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		test('network/our exception (no acquirer body) is classified as OUR_END', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('CHK');
			jest.spyOn(client, 'createOrderRequest').mockRejectedValue(new Error('gateway down'));

			const res = await client.createOrder('REQ-F8', order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('gateway down');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'gateway down',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		test('DB write failure while persisting failure_reason does not break the return', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			jest.spyOn(client, 'generateChecksum').mockResolvedValue('');
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));

			const res = await client.createOrder('REQ-F9', order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.render_data.message).toMatch(/Checksum generation failed/i);
		});
	});

	// -------- generateChecksum helper --------
	test('generateChecksum returns correct HMAC-SHA256 hex', async () => {
		const crypto = require('crypto');
		const data = JSON.stringify({ hello: 'world', n: 1 });
		const expected = crypto.createHmac('sha256', credential.SECRET_KEY).update(data).digest('hex');

		const actual = await client.generateChecksum(data, credential);
		expect(actual).toBe(expected);
		expect(actual).toHaveLength(64); // sha256 hex
	});

	// -------- createQRTransaction --------
	test('createQRTransaction success path: signs, calls createOrderRequest, returns redirect', async () => {
		const order = { ...baseOrder };
		const checksumSpy = jest.spyOn(client, 'generateChecksum').mockResolvedValue('QR-CHK');
		const reqSpy = jest
			.spyOn(client, 'createOrderRequest')
			.mockResolvedValue({ transactionId: 'QR-TXN', paymentUrl: 'https://pay.zaak/qr' });

		const res = await client.createQRTransaction('REQ9', order, credential);

		expect(checksumSpy).toHaveBeenCalledTimes(1);
		expect(reqSpy).toHaveBeenCalledTimes(1);

		const passedData = reqSpy.mock.calls[0][1];
		expect(passedData).toEqual(
			expect.objectContaining({
				merchantIdentifier: credential.IDENTIFIER,
				orderDetail: expect.objectContaining({
					orderId: order.trans_id,
					amount: Number(order.amount),
					currency: order.curr_code.toUpperCase(),
					email: order.customer_email,
					phone: order.customer_mobile,
				}),
				paymentInstrument: expect.objectContaining({ paymentMode: 'UPIAPP' }),
			})
		);

		expect(res.status).toBe(true);
		expect(res.type).toBe(viewTypes.REDIRECT);
		expect(res.acquirer_transaction_id).toBe('QR-TXN');
		expect(res.action_url).toBe('https://pay.zaak/qr');
		expect(res.raw_response).toEqual({ transactionId: 'QR-TXN', paymentUrl: 'https://pay.zaak/qr' });
	});

	test('createQRTransaction returns {status:false} when checksum missing', async () => {
		jest.spyOn(client, 'generateChecksum').mockResolvedValue('');
		const res = await client.createQRTransaction('REQ10', baseOrder, credential);
		expect(res).toEqual({ status: false });
	});

	test('createQRTransaction returns {status:false, error} when API throws', async () => {
		jest.spyOn(client, 'generateChecksum').mockResolvedValue('Q');
		jest.spyOn(client, 'createOrderRequest').mockRejectedValue(new Error('qr-api-down'));
		const res = await client.createQRTransaction('REQ11', baseOrder, credential);
		expect(res.status).toBe(false);
		expect(res.error).toBe('qr-api-down');
	});
});
