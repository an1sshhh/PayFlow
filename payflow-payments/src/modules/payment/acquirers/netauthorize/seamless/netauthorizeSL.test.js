jest.mock('mongoose', () => {
	function FakeSchema(def, opts) {
		this.def = def;
		this.opts = opts;
	}
	FakeSchema.Types = { ObjectId: function ObjectId() {} };
	FakeSchema.prototype.index = jest.fn();
	FakeSchema.prototype.plugin = jest.fn();
	FakeSchema.prototype.pre = jest.fn();
	FakeSchema.prototype.post = jest.fn();

	return {
		Schema: FakeSchema,
		model: jest.fn(() => ({})),
		Types: { ObjectId: function ObjectId() {} },
		connect: jest.fn(),
		connection: {},
	};
});

// 2) Mock config and common helpers (stable)
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: (x) => x,
}));

// 3) Mock Order MODEL BEFORE requiring SUT so real schema never loads
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));

// 4) Mock axios logger BEFORE requiring SUT
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));

// 5) Now require SUT and the (already-mocked) modules
const { NetauthorizeSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

describe('NetauthorizeSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-NA-SL-1';

	const credential = {
		YOUR_API_LOGIN_ID: 'LOGIN',
		YOUR_TRANSACTION_KEY: 'KEY',
		'API Endpoint': 'https://na.example.com/api',
	};

	const card_details = {
		card_number: '4111111111111111',
		exp_date: '12/30', // MM/YY
	};

	const orderBase = {
		_id: 'OID-1',
		trans_id: 'TXN-001',
		status: 'PENDING',
		amount: 12345, // cents
		payment_method_details: { card_details },
		acquirer_transaction_id: 'TRX-1',
		acquirer_info: { ...credential },
	};

	beforeEach(() => {
		client = new NetauthorizeSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('auth-captures and returns REDIRECT with acquirer_transaction_id', async () => {
			jest.spyOn(client, 'authCaptureTransactionApi').mockResolvedValue({
				status: true,
				statusData: { transactionResponse: { transId: 'TR-NEW' } },
			});
			Order.updateOne.mockResolvedValue({ matchedCount: 1 });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(client.authCaptureTransactionApi).toHaveBeenCalledWith(reqId, card_details, orderBase, credential);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				expect.objectContaining({
					acquirer_transaction_id: 'TR-NEW',
					status: 'PROCESSING',
				})
			);

			expect(res.status).toBe(true);
			expect(res.type).toBe('redirect');
			expect(res.acquirer_transaction_id).toBe('TR-NEW');
			expect(res.action_url).toBe(`https://app.example/core/payment/response/${orderBase._id}`);
		});

		it('fails when card details are missing', async () => {
			const res = await client.createOrder(reqId, { ...orderBase, payment_method_details: {} }, {}, credential);
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('ERROR');
			expect(res.message).toMatch(/Card details not found/i);
		});

		it('fails when credentials are invalid', async () => {
			const res = await client.createOrder(reqId, orderBase, {}, {});
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('ERROR');
			expect(res.message).toMatch(/Invalid credentials/i);
		});

		it('bubbles failure from authCaptureTransactionApi', async () => {
			jest.spyOn(client, 'authCaptureTransactionApi').mockResolvedValue({ status: false, message: 'boom' });

			const res = await client.createOrder(reqId, orderBase, {}, credential);
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('ERROR');
			expect(res.raw_response).toEqual({ status: false, message: 'boom' });
		});

		it('fails when transId is missing in gateway response', async () => {
			jest.spyOn(client, 'authCaptureTransactionApi').mockResolvedValue({ status: true, statusData: {} });

			const res = await client.createOrder(reqId, orderBase, {}, credential);
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('ERROR');
			expect(res.message).toMatch(/Transaction ID not received/i);
		});

		it('persists ACQUIRER failure_reason and returns flat failure fields on gateway error body', async () => {
			jest.spyOn(client, 'authCaptureTransactionApi').mockResolvedValue({
				status: true,
				statusData: {
					transactionResponse: {
						responseCode: '3',
						errors: [{ errorCode: '11', errorText: 'A duplicate transaction has been submitted.' }],
					},
					messages: { resultCode: 'Error', message: [{ code: 'E00027', text: 'The transaction was unsuccessful.' }] },
				},
			});

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('11');
			expect(res.failure_message).toBe('A duplicate transaction has been submitted.');
			expect(res.failure_step).toBe('CREATE_ORDER');

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '11',
						message: 'A duplicate transaction has been submitted.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on missing card details', async () => {
			const res = await client.createOrder(reqId, { ...orderBase, payment_method_details: {} }, {}, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CARD_DETAILS_MISSING');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', code: 'CARD_DETAILS_MISSING' }) }
			);
		});

		it('persists OUR_END failure_reason when createOrder throws', async () => {
			jest.spyOn(client, 'authCaptureTransactionApi').mockRejectedValue(new Error('socket hang up'));

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('socket hang up');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', code: 'CREATE_ORDER_EXCEPTION' }) }
			);
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('maps success path when responseCode=1', async () => {
			jest.spyOn(client, 'callStatusApi').mockResolvedValue({
				status: true,
				statusData: {
					transaction: {
						responseCode: 1,
						payment: { creditCard: { cardNumber: 'XXXX1111' } },
						authCode: 'AUTH-1',
					},
					messages: { message: [{ code: 'I000', text: 'Approved' }] },
				},
			});

			const res = await client.statusCheck(reqId, orderBase, credential);

			expect(client.callStatusApi).toHaveBeenCalledWith(
				reqId,
				orderBase,
				orderBase.acquirer_transaction_id,
				credential
			);
			expect(res.success).toBe(true);
			expect(res.data.status).toBe(true);
			expect(res.data.status_code).toBe('I000');
			expect(res.data.acquirer_transaction_id).toBe(orderBase.acquirer_transaction_id);
			expect(res.data.payment_id).toBe(orderBase.trans_id);
			expect(res.data.payment_gateway_response.supplier_id).toBe(orderBase.acquirer_transaction_id);
		});

		it('maps failure path: responseCode 2 → DECLINED', async () => {
			jest.spyOn(client, 'callStatusApi').mockResolvedValue({
				status: true,
				statusData: {
					transaction: { responseCode: 2 },
					messages: { message: [{ code: 'E002', text: 'Declined' }] },
				},
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('DECLINED');
			expect(res.raw_response).toBeDefined();
		});

		it('adds ACQUIRER failure fields on DECLINED (responseCode 2)', async () => {
			jest.spyOn(client, 'callStatusApi').mockResolvedValue({
				status: true,
				statusData: {
					transaction: {
						responseCode: 2,
						responseReasonCode: 2,
						responseReasonDescription: 'This transaction has been declined.',
					},
					messages: { resultCode: 'Ok', message: [{ code: 'I00001', text: 'Successful.' }] },
				},
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('DECLINED');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('2');
			expect(res.failure_message).toBe('This transaction has been declined.');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies CVV/authentication decline with step 3DS', async () => {
			jest.spyOn(client, 'callStatusApi').mockResolvedValue({
				status: true,
				statusData: {
					transaction: {
						responseCode: 2,
						responseReasonCode: 78,
						responseReasonDescription: 'The card code (CVV) is invalid.',
					},
				},
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('78');
			expect(res.failure_step).toBe('3DS');
		});

		it('does not emit failure fields for held-for-review (responseCode 4)', async () => {
			jest.spyOn(client, 'callStatusApi').mockResolvedValue({
				status: true,
				statusData: { transaction: { responseCode: 4 } },
			});

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('Held for Review');
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_code).toBeUndefined();
		});

		it('emits OUR_END failure fields when callStatusApi fails', async () => {
			jest.spyOn(client, 'callStatusApi').mockResolvedValue({ status: false, message: 'down' });

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('STATUS_API_ERROR');
			expect(res.failure_message).toBe('down');
			expect(res.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('returns ERROR when callStatusApi fails', async () => {
			jest.spyOn(client, 'callStatusApi').mockResolvedValue({ status: false, message: 'down' });

			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.status_code).toBe('ERROR');
		});

		it('catches thrown errors and returns status:false with error', async () => {
			jest.spyOn(client, 'callStatusApi').mockImplementation(() => {
				throw new Error('boom');
			});
			const res = await client.statusCheck(reqId, orderBase, credential);
			expect(res.status).toBe(false);
			expect(res.error).toBeInstanceOf(Error);
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		const baseFindOneOK = {
			acquirer_transaction_id: 'TRX-RF-1',
			payment_method_details: { card_details: { mask_card_number: 'XXXXXXXXXXXX1111' } },
			amount: 5000,
		};

		it('invalid inputs → status false', async () => {
			const res = await client.refund(reqId, { _id: 'OID-X' }, credential, null);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Invalid order or refund amount/i);
		});

		it('order not found', async () => {
			Order.findOne.mockResolvedValueOnce(null);
			const res = await client.refund(reqId, { _id: 'OID-X', trans_id: 'TXN-X' }, credential, 100);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Order not found');
		});

		it('transaction id missing in order', async () => {
			Order.findOne.mockResolvedValueOnce({ ...baseFindOneOK, acquirer_transaction_id: undefined });
			const res = await client.refund(reqId, { _id: 'OID-X', trans_id: 'TXN-X' }, credential, 100);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Transaction ID not found in order');
		});

		it('status API fails', async () => {
			Order.findOne.mockResolvedValueOnce(baseFindOneOK);
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({ status: false, message: 'nope' });

			const res = await client.refund(reqId, { _id: 'OID-X', trans_id: 'TXN-X' }, credential, 100);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Failed to check transaction status');
			expect(res.raw_response).toEqual({ status: false, message: 'nope' });
		});

		it('missing last4 → error', async () => {
			Order.findOne.mockResolvedValueOnce({
				...baseFindOneOK,
				payment_method_details: { card_details: { mask_card_number: '' } },
			});
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'settledSuccessfully' } },
			});

			const res = await client.refund(reqId, { _id: 'OID-X', trans_id: 'TXN-X' }, credential, 100);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Card number not found in payment details');
		});

		it('settledSuccessfully → calls callRefundApi and returns its data', async () => {
			Order.findOne.mockResolvedValueOnce(baseFindOneOK);
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'settledSuccessfully' } },
			});

			jest.spyOn(client, 'callRefundApi').mockResolvedValueOnce({
				success: true,
				data: {
					status: true,
					status_code: 'REFUNDED',
					payment_ref: 'RR-1',
					refundid: 'RR-1',
					payment_id: 'TXN-OK',
					raw_response: { ok: 1 },
				},
			});

			const res = await client.refund(reqId, { _id: 'OID-OK', trans_id: 'TXN-OK' }, credential, 100);
			expect(client.callRefundApi).toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_ref).toBe('RR-1');
		});

		it('capturedPendingSettlement full refund → calls void API', async () => {
			Order.findOne.mockResolvedValueOnce({ ...baseFindOneOK, amount: 100 });
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: {
					transactionStatus: 'capturedPendingSettlement',
					transaction: { transactionStatus: 'capturedPendingSettlement' },
				},
			});
			jest.spyOn(client, 'callVoidApi').mockResolvedValueOnce({
				success: true,
				data: {
					status: true,
					status_code: 'REFUNDED',
					payment_ref: 'V-1',
					refundid: 'V-1',
					payment_id: 'TXN-V',
					raw_response: { ok: 1 },
				},
			});

			const res = await client.refund(reqId, { _id: 'OID-V', trans_id: 'TXN-V' }, credential, 100);
			expect(client.callVoidApi).toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_ref).toBe('V-1');
		});

		it('capturedPendingSettlement partial refund → error', async () => {
			Order.findOne.mockResolvedValueOnce({ ...baseFindOneOK, amount: 1000 });
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'capturedPendingSettlement' } },
			});

			const res = await client.refund(reqId, { _id: 'OID-V2', trans_id: 'TXN-V2' }, credential, 500);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Only full refund allowed/i);
		});

		it('unsupported transaction status → error', async () => {
			Order.findOne.mockResolvedValueOnce(baseFindOneOK);
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'voided' } },
			});

			const res = await client.refund(reqId, { _id: 'OID-U', trans_id: 'TXN-U' }, credential, 100);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Refund not allowed for transaction status: voided');
		});
	});

	// ---------- lower-level helpers (smoke) ----------
	describe('helper API calls (smoke)', () => {
		it('callStatusApi posts to API Endpoint with auth + metadata', async () => {
			axios.post.mockResolvedValueOnce({ data: { foo: 'bar' } });

			const out = await client.callStatusApi(reqId, orderBase, 'TR-STAT', credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential['API Endpoint'],
				expect.objectContaining({
					getTransactionDetailsRequest: expect.objectContaining({
						merchantAuthentication: {
							name: credential.YOUR_API_LOGIN_ID,
							transactionKey: credential.YOUR_TRANSACTION_KEY,
						},
						transId: 'TR-STAT',
					}),
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(out).toEqual({ status: true, statusData: { foo: 'bar' } });
		});

		it('authCaptureTransactionApi builds body with formatted exp date and posts', async () => {
			axios.post.mockResolvedValueOnce({ data: { ok: 1 } });

			const res = await client.authCaptureTransactionApi(reqId, card_details, orderBase, credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential['API Endpoint'],
				expect.objectContaining({
					createTransactionRequest: expect.objectContaining({
						merchantAuthentication: {
							name: credential.YOUR_API_LOGIN_ID,
							transactionKey: credential.YOUR_TRANSACTION_KEY,
						},
						transactionRequest: expect.objectContaining({
							transactionType: 'authCaptureTransaction',
							amount: orderBase.amount / 100,
							payment: {
								creditCard: {
									cardNumber: card_details.card_number,
									expirationDate: '2030-12',
								},
							},
						}),
					}),
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.processTransaction }),
				})
			);
			expect(res).toEqual({ status: true, statusData: { ok: 1 } });
		});

		it('callRefundApi maps responseCode 1 → REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionResponse: { responseCode: '1', refTransID: 'RR-1' } },
			});

			const order = { ...orderBase, acquirer_info: { ...credential } };
			const out = await client.callRefundApi(reqId, order, 10, { creditCard: { expirationDate: 'XXXX' } }, '1111');

			expect(axios.post).toHaveBeenCalledWith(
				credential['API Endpoint'],
				expect.objectContaining({
					createTransactionRequest: expect.any(Object),
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.refundOrder }),
				})
			);
			expect(out.success).toBe(true);
			expect(out.status_code).toBe('REFUNDED');
			expect(out.payment_ref).toBe('RR-1');
		});

		it('callVoidApi maps responseCode 4 → REFUND_PENDING', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionResponse: { responseCode: '4', transId: 'VV-4' } },
			});

			const out = await client.callVoidApi(reqId, orderBase, 10, {}, '1111');
			expect(out.success).toBe(true);
			expect(out.status_code).toBe('REFUND_PENDING');
			expect(out.payment_ref).toBe('VV-4');
		});
	});
});
