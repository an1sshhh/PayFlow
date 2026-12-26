jest.mock('../../../../../config.js', () => ({
	encrypt_password: 'ENC_PWD', //NOSONAR
}));

jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: (x) => x,
}));

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));

jest.mock('../../../../../database/models/order.js', () => ({
	findOne: jest.fn(),
	updateOne: jest.fn(),
}));

// 2) Now require modules that use those mocks
const { NetauthorizeNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { HttpStatus } = require('../../../../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { Steps } = require('../../acqNames.js');

describe('NetauthorizeNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-NA-1';

	const merchantInfo = {
		_id: 'MID-1',
		name: 'Shop',
		services: ['cards'],
		logo: 'logo.png',
	};

	const credential = { SOME: 'CRED' };

	const orderBase = {
		_id: 'OID-1',
		trans_id: 'TXN-001',
		amount: 12345,
		curr_code: 'USD',
		merchant_order_token: 'M-OT-1',
		status: 'INIT',
		acquirer_info: {
			YOUR_API_LOGIN_ID: 'LOGIN',
			YOUR_TRANSACTION_KEY: 'KEY',
			API_URL: 'https://na.api/endpoint',
		},
	};

	beforeEach(() => {
		client = new NetauthorizeNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('returns render payload with hostpage_curacao view and dec_key from config', async () => {
			const res = await client.createOrder(reqId, orderBase, merchantInfo, credential);

			expect(res.success).toBe(true);
			expect(res.statusCode).toBe(HttpStatus.OK);
			expect(res.render_type).toBe('render');

			const r = res.render_data;
			expect(r.view_name).toBe('hostpage_curacao');

			expect(r.order._id).toBe(String(orderBase._id));
			expect(r.order.amount).toBe(orderBase.amount);
			expect(r.order.currency).toBe(orderBase.curr_code);
			expect(r.order.merchant_order_token).toBe(orderBase.merchant_order_token);
			expect(r.order.initial_status).toBe(orderBase.status);

			expect(r.merchant._id).toBe(String(merchantInfo._id));
			expect(r.merchant.name).toBe(merchantInfo.name);
			expect(r.merchant.services).toEqual(merchantInfo.services);
			expect(r.merchant.logo).toBe(merchantInfo.logo);

			expect(r.acquirer).toBe(credential);
			expect(r.isNetauthorize).toBe(true);
			expect(r.credential).toBe(credential);
			expect(r.stepStatus).toBe(StepStatus.CAPTURE_CREATED);
			expect(r.dec_key).toBe('ENC_PWD');
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('returns status false when transaction id cannot be derived', async () => {
			const ord = { ...orderBase, callbackdata: {}, acquirer_transaction_id: undefined };
			const res = await client.statusCheck(reqId, ord, merchantInfo);

			expect(res.status).toBe(false);
			expect(res.status_code).toBe('ERROR');
			expect(res.raw_response).toEqual({});
			expect(res.payment_gateway_response).toEqual({ payment_details: {} });
		});

		it('derives transaction id from DB and returns success=true', async () => {
			const ord = { ...orderBase, trans_id: 'TXN-OK', callbackdata: {}, acquirer_transaction_id: 'WILL_BE_IGNORED' };

			Order.findOne.mockResolvedValueOnce({ acquirer_transaction_id: 'TRANS-123' });

			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: {
					transaction: {
						transactionStatus: 'captured',
						responseCode: 1,
						payment: { creditCard: { cardNumber: 'XXXX1111' } },
						authCode: 'AUTH-1',
					},
					messages: { message: [{ code: 'I000', text: 'OK' }] },
				},
			});

			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.statusCheck(reqId, ord, merchantInfo);

			expect(Order.findOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 1 });
			expect(client.callStatusApi).toHaveBeenCalledWith(reqId, ord, 'TRANS-123');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: ord._id },
				expect.objectContaining({
					acquirer_transaction_id: 'TRANS-123',
					payment_method_details: expect.any(String),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data.status).toBe(true);
			expect(res.data.status_code).toBe('I000');
			expect(res.data.payment_ref).toBe('TRANS-123');
			expect(res.data.acquirer_transaction_id).toBe('TRANS-123');
			expect(res.data.payment_id).toBe('TXN-OK');
			expect(res.data.message).toBe('OK');
			expect(res.data.payment_gateway_response.authCode).toBe('AUTH-1');
		});

		it('maps failure path from responseCode 2 → DECLINED', async () => {
			const ord = { ...orderBase, callbackdata: {}, acquirer_transaction_id: 'SOME' };
			Order.findOne.mockResolvedValueOnce({ acquirer_transaction_id: 'TRANS-DECL' });

			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: {
					transaction: {
						responseCode: 2,
						// add these so _updateOrderDetails doesn't crash
						payment: { creditCard: { cardNumber: 'XXXX1111' } },
					},
					messages: { message: [{ code: 'E002', text: 'Declined' }] },
				},
			});

			const res = await client.statusCheck(reqId, ord, merchantInfo);
			expect(res.success).toBe(false);
			expect(res.data.status).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
		});

		it('adds ACQUIRER failure classification on DECLINED (responseCode 2)', async () => {
			const ord = { ...orderBase, callbackdata: {}, acquirer_transaction_id: 'SOME' };
			Order.findOne.mockResolvedValueOnce({ acquirer_transaction_id: 'TRANS-DECL' });

			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: {
					transaction: {
						responseCode: 2,
						responseReasonCode: 2,
						responseReasonDescription: 'This transaction has been declined.',
						payment: { creditCard: { cardNumber: 'XXXX1111' } },
					},
					messages: { resultCode: 'Ok', message: [{ code: 'I00001', text: 'Successful.' }] },
				},
			});

			const res = await client.statusCheck(reqId, ord, merchantInfo);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('2');
			expect(res.data.failure_message).toBe('This transaction has been declined.');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies CVV/authentication decline with step 3DS', async () => {
			const ord = { ...orderBase, callbackdata: {}, acquirer_transaction_id: 'SOME' };
			Order.findOne.mockResolvedValueOnce({ acquirer_transaction_id: 'TRANS-CVV' });

			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: {
					transaction: {
						responseCode: 2,
						responseReasonCode: 65,
						responseReasonDescription: 'This transaction has been declined due to the card code.',
						payment: { creditCard: { cardNumber: 'XXXX1111' } },
					},
				},
			});

			const res = await client.statusCheck(reqId, ord, merchantInfo);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('65');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('does not emit failure fields for held-for-review (responseCode 4)', async () => {
			const ord = { ...orderBase, callbackdata: {}, acquirer_transaction_id: 'SOME' };
			Order.findOne.mockResolvedValueOnce({ acquirer_transaction_id: 'TRANS-HELD' });

			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: {
					transaction: {
						responseCode: 4,
						payment: { creditCard: { cardNumber: 'XXXX1111' } },
					},
				},
			});

			const res = await client.statusCheck(reqId, ord, merchantInfo);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('Held for Review');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('emits OUR_END failure fields when transaction id cannot be derived', async () => {
			const ord = { ...orderBase, callbackdata: {}, acquirer_transaction_id: undefined };
			const res = await client.statusCheck(reqId, ord, merchantInfo);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('TRANSACTION_ID_MISSING');
			expect(res.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('accepts transaction (opaque data) then succeeds', async () => {
			const ord = { ...orderBase, callbackdata: { dataDescriptor: 'dd', dataValue: 'vv' } };

			jest.spyOn(client, 'acceptTransactionApi').mockResolvedValueOnce({
				status: true,
				statusData: { transactionResponse: { transId: 'TR-OPAQUE' } },
			});

			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: {
					transaction: {
						transactionStatus: 'captured',
						responseCode: 1,
						payment: { creditCard: { cardNumber: 'XXXX2222' } },
						authCode: 'AUTH-2',
					},
					messages: { message: [{ code: 'I001', text: 'OK2' }] },
				},
			});

			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.statusCheck(reqId, ord, merchantInfo);
			expect(client.acceptTransactionApi).toHaveBeenCalled();
			expect(client.callStatusApi).toHaveBeenCalledWith(reqId, ord, 'TR-OPAQUE');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('I001');
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		const baseFindOneOK = {
			acquirer_transaction_id: 'ACQ-123',
			payment_method_details: JSON.stringify({
				type: 'CARD',
				card_details: { card_number: '4111111111111111' },
			}),
			amount: 5000,
		};

		it('invalid inputs → status false', async () => {
			const res = await client.refund(reqId, { _id: 'OID-X' }, credential, null);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Invalid order or refund amount/i);
		});

		it('order not found', async () => {
			Order.findOne.mockResolvedValueOnce(null);
			const res = await client.refund(
				reqId,
				{ _id: 'OID-X', trans_id: 'TXN-X', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Order not found');
		});

		it('transaction id missing in order', async () => {
			Order.findOne.mockResolvedValueOnce({ ...baseFindOneOK, acquirer_transaction_id: undefined });
			const res = await client.refund(
				reqId,
				{ _id: 'OID-X', trans_id: 'TXN-X', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Transaction ID not found in order');
		});

		it('status API fails', async () => {
			Order.findOne.mockResolvedValueOnce(baseFindOneOK);
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({ status: false, message: 'boom' });

			const res = await client.refund(
				reqId,
				{ _id: 'OID-X', trans_id: 'TXN-X', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Failed to check transaction status');
			expect(res.raw_response).toEqual({ status: false, message: 'boom' });
		});

		it('invalid payment method details (JSON parse error)', async () => {
			Order.findOne.mockResolvedValueOnce({
				acquirer_transaction_id: 'ACQ-123',
				payment_method_details: '{bad json',
				amount: 5000,
			});
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'settledSuccessfully' } },
			});

			const res = await client.refund(
				reqId,
				{ _id: 'OID-X', trans_id: 'TXN-X', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Invalid payment method details');
		});

		it('missing card last4 → error', async () => {
			Order.findOne.mockResolvedValueOnce({
				acquirer_transaction_id: 'ACQ-123',
				payment_method_details: JSON.stringify({ type: 'CARD', card_details: { card_number: '' } }),
				amount: 5000,
			});
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'settledSuccessfully' } },
			});

			const res = await client.refund(
				reqId,
				{ _id: 'OID-X', trans_id: 'TXN-X', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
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
					payment_ref: 'RREF-1',
					refundid: 'RREF-1',
					payment_id: 'TXN-OK',
					raw_response: { ok: 1 },
				},
			});

			const res = await client.refund(
				reqId,
				{ _id: 'OID-OK', trans_id: 'TXN-OK', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
			expect(client.callRefundApi).toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_ref).toBe('RREF-1');
		});

		it('capturedPendingSettlement full refund → calls void API', async () => {
			Order.findOne.mockResolvedValueOnce({ ...baseFindOneOK, amount: 100 });
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'capturedPendingSettlement' } },
			});

			jest.spyOn(client, 'callVoidApi').mockResolvedValueOnce({
				success: true,
				data: {
					status: true,
					status_code: 'REFUNDED',
					payment_ref: 'VOID-1',
					refundid: 'VOID-1',
					payment_id: 'TXN-V',
					raw_response: { ok: 1 },
				},
			});

			const res = await client.refund(
				reqId,
				{ _id: 'OID-V', trans_id: 'TXN-V', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
			expect(client.callVoidApi).toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_ref).toBe('VOID-1');
		});

		it('capturedPendingSettlement partial refund → error', async () => {
			Order.findOne.mockResolvedValueOnce({ ...baseFindOneOK, amount: 1000 });
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'capturedPendingSettlement' } },
			});

			const res = await client.refund(
				reqId,
				{ _id: 'OID-V2', trans_id: 'TXN-V2', acquirer_info: orderBase.acquirer_info },
				credential,
				500
			);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Only full refund allowed/i);
		});

		it('unsupported transaction status → error', async () => {
			Order.findOne.mockResolvedValueOnce(baseFindOneOK);
			jest.spyOn(client, 'callStatusApi').mockResolvedValueOnce({
				status: true,
				statusData: { transaction: { transactionStatus: 'voided' } },
			});

			const res = await client.refund(
				reqId,
				{ _id: 'OID-U', trans_id: 'TXN-U', acquirer_info: orderBase.acquirer_info },
				credential,
				100
			);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Refund not allowed for transaction status: voided');
		});
	});

	// ---------- lower-level helpers (smoke) ----------
	describe('callStatusApi / callRefundApi / callVoidApi (smoke)', () => {
		it('callStatusApi posts to API_URL with proper metadata', async () => {
			const ord = { ...orderBase };
			axios.post.mockResolvedValueOnce({ data: { foo: 'bar' } });

			const out = await client.callStatusApi(reqId, ord, 'TRANS-X');

			expect(axios.post).toHaveBeenCalledWith(
				ord.acquirer_info.API_URL,
				expect.objectContaining({ getTransactionDetailsRequest: expect.any(Object) }),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(out).toEqual({ status: true, statusData: { foo: 'bar' } });
		});

		it('callRefundApi maps responseCode 1 → REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionResponse: { responseCode: '1', refTransID: 'RR-1' } },
			});

			const res = await client.callRefundApi(
				reqId,
				{ ...orderBase, trans_id: 'TXN-R1' },
				10,
				{ creditCard: { expirationDate: '12-34' } },
				'1111'
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('RR-1');
		});

		it('callVoidApi maps responseCode 4 → REFUND_PENDING', async () => {
			axios.post.mockResolvedValueOnce({
				data: { transactionResponse: { responseCode: '4', transId: 'VV-4' } },
			});

			const res = await client.callVoidApi({ ...orderBase, trans_id: 'TXN-V4' }, 10, {}, '1111');
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.payment_ref).toBe('VV-4');
		});
	});
});
