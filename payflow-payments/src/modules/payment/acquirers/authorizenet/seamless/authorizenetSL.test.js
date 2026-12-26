const { AuthorizenetSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => amt),
}));

describe('AuthorizenetSeamlessClient', () => {
	let client;

	const credential = {
		API_LOGIN_ID: 'login_123',
		TRANSACTION_KEY: 'txn_key_123',
		SIGNATURE_KEY: 'AABBCC',
		BASE_URL: 'https://apitest.authorize.net',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'USD',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		billing_details: { country: 'US' },
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new AuthorizenetSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder('REQ1', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('approved (responseCode 1) -> success action_url + saves temp_order_id', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					messages: { resultCode: 'Ok', message: [{ code: 'I00001', text: 'Successful.' }] },
					transactionResponse: {
						responseCode: '1',
						transId: '60123456789',
						messages: [{ code: '1', description: 'This transaction has been approved.' }],
					},
				},
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			// amount in MAJOR units with 2 decimals and expiry converted to YYYY-MM.
			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(`${credential.BASE_URL}/xml/v1/request.api`);
			const txnReq = body.createTransactionRequest.transactionRequest;
			expect(txnReq.amount).toBe('123.45');
			expect(txnReq.payment.creditCard.expirationDate).toBe('2030-12');
			expect(txnReq.payment.creditCard.cardNumber).toBe('4111111111111111');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ temp_order_id: '60123456789', acquirer_transaction_id: '60123456789' }
			);
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID_1',
			});
		});

		it('declined (responseCode 2) -> error render + persists ACQUIRER failure_reason (AUTHORIZATION step)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					messages: { resultCode: 'Ok', message: [{ code: 'I00001', text: 'Successful.' }] },
					transactionResponse: {
						responseCode: '2',
						transId: '0',
						errors: [{ errorCode: '2', errorText: 'This transaction has been declined.' }],
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '2',
						message: 'This transaction has been declined.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('held for review (responseCode 4) -> RISK failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					messages: { resultCode: 'Ok' },
					transactionResponse: {
						responseCode: '4',
						transId: '60123456790',
						messages: [{ code: '253', description: 'Your order has been received and is being held for review.' }],
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ failure_reason: expect.objectContaining({ source: 'RISK', code: '4', step: 'CREATE_ORDER' }) }
			);
		});

		it('API-level Error resultCode (no transactionResponse) -> OUR_END failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					messages: {
						resultCode: 'Error',
						message: [{ code: 'E00007', text: 'User authentication failed due to invalid authentication values.' }],
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'E00007',
						message: 'User authentication failed due to invalid authentication values.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('parses a BOM-prefixed string response body', async () => {
			const raw =
				'﻿' +
				JSON.stringify({
					messages: { resultCode: 'Ok' },
					transactionResponse: { responseCode: '1', transId: '60999' },
				});
			axios.post.mockResolvedValueOnce({ data: raw });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ temp_order_id: '60999', acquirer_transaction_id: '60999' }
			);
		});

		it('missing credentials -> OUR_END failure_reason and no API call', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			const res = await client.createOrder('REQ7', baseOrder, {}, { BASE_URL: credential.BASE_URL });
			expect(res.status).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', code: 'MISSING_CREDENTIALS' }) }
			);
		});

		it('network exception (no response) -> OUR_END failure_reason', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ8', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('settledSuccessfully -> success payload + saves acquirer_transaction_id', async () => {
			const order = { ...baseOrder, temp_order_id: '60123456789' };
			axios.post.mockResolvedValueOnce({
				data: {
					messages: { resultCode: 'Ok' },
					transaction: {
						transId: '60123456789',
						transactionStatus: 'settledSuccessfully',
						order: { invoiceNumber: 'TXN_001' },
					},
				},
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.statusCheck('REQ9', order, credential);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.BASE_URL}/xml/v1/request.api`,
				expect.objectContaining({
					getTransactionDetailsRequest: expect.objectContaining({ transId: '60123456789' }),
				}),
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: '60123456789' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('settledSuccessfully');
			expect(res.data.payment_id).toBe('60123456789');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('declined -> failure with ACQUIRER failure_* fields', async () => {
			const order = { ...baseOrder, temp_order_id: '60123456799' };
			axios.post.mockResolvedValueOnce({
				data: {
					messages: { resultCode: 'Ok' },
					transaction: {
						transId: '60123456799',
						transactionStatus: 'declined',
						responseCode: 2,
						responseReasonDescription: 'This transaction has been declined.',
					},
				},
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.statusCheck('REQ10', order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'declined',
					failure_source: 'ACQUIRER',
					failure_message: 'This transaction has been declined.',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('fails when no transaction reference is available', async () => {
			const res = await client.statusCheck('REQ11', { ...baseOrder }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a refundTransaction with last-4, refTransId and converted amount', async () => {
			const order = { ...baseOrder, temp_order_id: '60123456789' };
			convertRefundAmount.mockReturnValueOnce(50.5);
			axios.post.mockResolvedValueOnce({
				data: {
					messages: { resultCode: 'Ok' },
					transactionResponse: { responseCode: '1', transId: '60555', transactionStatus: 'refundPendingSettlement' },
				},
			});

			const res = await client.refund('REQ12', order, credential, 5050);

			const [, body, cfg] = axios.post.mock.calls[0];
			const txnReq = body.createTransactionRequest.transactionRequest;
			expect(txnReq.transactionType).toBe('refundTransaction');
			expect(txnReq.amount).toBe('50.50');
			expect(txnReq.refTransId).toBe('60123456789');
			expect(txnReq.payment.creditCard.cardNumber).toBe('1111');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'refundPendingSettlement',
				refundid: '60555',
				raw_response: expect.any(Object),
			});
		});

		it('returns normalized failure on a declined refund', async () => {
			const order = { ...baseOrder, temp_order_id: '60123456789' };
			convertRefundAmount.mockReturnValueOnce(10);
			axios.post.mockResolvedValueOnce({
				data: {
					messages: { resultCode: 'Ok' },
					transactionResponse: {
						responseCode: '3',
						errors: [
							{
								errorCode: '54',
								errorText: 'The referenced transaction does not meet the criteria for issuing a credit.',
							},
						],
					},
				},
			});

			const res = await client.refund('REQ13', order, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.error_code).toBe('54');
			expect(res.message).toMatch(/does not meet the criteria/);
		});
	});

	describe('webhook', () => {
		const rawBody = JSON.stringify({
			eventType: 'net.authorize.payment.authcapture.created',
			payload: { responseCode: 1, id: '60123456789', invoiceNumber: 'TXN_001' },
		});

		function sign(body, key) {
			return require('crypto').createHmac('sha512', key).update(body).digest('hex').toUpperCase();
		}

		it('verifies a valid signature and normalizes an approved event', async () => {
			const res = await client.webhook({
				headers: { 'x-anet-signature': `sha512=${sign(rawBody, credential.SIGNATURE_KEY)}` },
				rawBody,
				body: JSON.parse(rawBody),
				credential,
			});
			expect(res.success).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.data.payment_id).toBe('60123456789');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a bad signature with OUR_END failure_*', async () => {
			const res = await client.webhook({
				headers: { 'x-anet-signature': 'sha512=DEADBEEF' },
				rawBody,
				body: JSON.parse(rawBody),
				credential,
			});
			expect(res.success).toBe(false);
			expect(res.verified).toBe(false);
			expect(res.data.status_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('adds ACQUIRER failure_* (WEBHOOK step) on a declined event', async () => {
			const declinedBody = JSON.stringify({
				eventType: 'net.authorize.payment.authcapture.created',
				payload: { responseCode: 2, id: '60123456790', invoiceNumber: 'TXN_002' },
			});
			const res = await client.webhook({
				headers: { 'x-anet-signature': `sha512=${sign(declinedBody, credential.SIGNATURE_KEY)}` },
				rawBody: declinedBody,
				body: JSON.parse(declinedBody),
				credential,
			});
			expect(res.success).toBe(false);
			expect(res.verified).toBe(true);
			expect(res.data).toEqual(expect.objectContaining({ failure_source: 'ACQUIRER', failure_step: 'WEBHOOK' }));
		});
	});
});
