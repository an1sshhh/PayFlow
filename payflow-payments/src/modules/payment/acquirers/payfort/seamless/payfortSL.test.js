const crypto = require('crypto');

const { PayfortSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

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

/** Recomputes the PayFort signature the same way the client must. */
function payfortSign(params, phrase) {
	const sorted = Object.keys(params)
		.filter((key) => key !== 'signature' && params[key] !== undefined && params[key] !== null && params[key] !== '')
		.sort()
		.map((key) => `${key}=${params[key]}`)
		.join('');
	return crypto.createHash('sha256').update(`${phrase}${sorted}${phrase}`).digest('hex').toLowerCase();
}

/** Builds a signed FortAPI response body fixture. */
function signedResponse(fields, phrase) {
	return { ...fields, signature: payfortSign(fields, phrase) };
}

describe('PayfortSeamlessClient', () => {
	let client;

	const credential = {
		MERCHANT_IDENTIFIER: 'MerchantID1',
		ACCESS_CODE: 'AccessCode1',
		SHA_REQUEST_PHRASE: 'REQ_PHRASE',
		SHA_RESPONSE_PHRASE: 'RESP_PHRASE',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'AED',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		desc: 'Test Pay',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4005550000000001',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new PayfortSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder('REQ1', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('persists OUR_END failure_reason and renders an error when creds are missing', async () => {
			const res = await client.createOrder('REQ2', baseOrder, {}, {});

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(axios.post).not.toHaveBeenCalled();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('sends a signed PURCHASE with minor-unit amount and YYMM expiry', async () => {
			axios.post.mockResolvedValueOnce({
				data: signedResponse(
					{
						command: 'PURCHASE',
						merchant_reference: 'TXN_001',
						fort_id: 'FORT-1',
						status: '14',
						response_code: '14000',
						response_message: 'Success',
					},
					credential.SHA_RESPONSE_PHRASE
				),
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ3', baseOrder, {}, credential);

			const [url, params, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://sbpaymentservices.payfort.com/FortAPI/paymentApi');
			expect(params.command).toBe('PURCHASE');
			expect(params.amount).toBe(12345); // 123.45 AED -> minor units
			expect(params.currency).toBe('AED');
			expect(params.card_number).toBe('4005550000000001');
			expect(params.expiry_date).toBe('3012'); // 'MM/YY' -> 'YYMM'
			expect(params.card_security_code).toBe('123');
			expect(params.return_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
			expect(params.signature).toBe(payfortSign(params, credential.SHA_REQUEST_PHRASE));
			expect(cfg.metadata).toEqual(expect.objectContaining({ name: 'PAYFORT', type: 'SL' }));
		});

		it('status 14 -> saves fort_id and redirects to our response handler', async () => {
			axios.post.mockResolvedValueOnce({
				data: signedResponse(
					{
						command: 'PURCHASE',
						merchant_reference: 'TXN_001',
						fort_id: 'FORT-1',
						status: '14',
						response_code: '14000',
						response_message: 'Success',
					},
					credential.SHA_RESPONSE_PHRASE
				),
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'FORT-1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID_1',
			});
		});

		it('3ds_url present -> redirects the customer to the ACS page', async () => {
			axios.post.mockResolvedValueOnce({
				data: signedResponse(
					{
						'3ds_url': 'https://sbcheckout.payfort.com/secure3ds/goto3ds',
						command: 'PURCHASE',
						merchant_reference: 'TXN_001',
						fort_id: 'FORT-2',
						status: '20',
						response_code: '20064',
						response_message: '3-D Secure check requested',
					},
					credential.SHA_RESPONSE_PHRASE
				),
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://sbcheckout.payfort.com/secure3ds/goto3ds',
			});
		});

		it('persists ACQUIRER failure_reason with CREATE_ORDER step on a synchronous decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: signedResponse(
					{
						command: 'PURCHASE',
						merchant_reference: 'TXN_001',
						fort_id: 'FORT-3',
						status: '13',
						response_code: '13051',
						response_message: 'Insufficient funds',
					},
					credential.SHA_RESPONSE_PHRASE
				),
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toBe('Insufficient funds');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '13051',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
			// raw must never carry card data.
			const failureWrite = Order.updateOne.mock.calls.find(([, update]) => update.failure_reason)[1];
			expect(JSON.stringify(failureWrite)).not.toContain(baseOrder.payment_method_details.card_details.card_number);
		});

		it('persists OUR_END SIGNATURE_MISMATCH when the response signature does not verify', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: '14',
					response_code: '14000',
					response_message: 'Success',
					fort_id: 'FORT-4',
					signature: 'bad',
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ7', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'SIGNATURE_MISMATCH',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when the FortAPI call throws without a PayFort body', async () => {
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
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('verifies a signed 3DS return on callbackdata and returns the normalized payload', async () => {
			const cb = signedResponse(
				{
					merchant_reference: 'TXN_001',
					fort_id: 'FORT-5',
					status: '14',
					response_code: '14000',
					response_message: 'Success',
				},
				credential.SHA_RESPONSE_PHRASE
			);

			const res = await client.statusCheck('REQ9', { ...baseOrder, callbackdata: cb }, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { acquirer_transaction_id: 'FORT-5' });
			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({ status_code: '14', payment_ref: 'TXN_001', payment_id: 'FORT-5' })
			);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('rejects a tampered callback as OUR_END SIGNATURE_MISMATCH', async () => {
			const cb = signedResponse(
				{ merchant_reference: 'TXN_001', status: '14', response_code: '14000', response_message: 'Success' },
				credential.SHA_RESPONSE_PHRASE
			);
			cb.status = '13'; // tamper after signing

			const res = await client.statusCheck('REQ10', { ...baseOrder, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('queries CHECK_STATUS by merchant_reference and returns flat failure_* fields on a decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					merchant_reference: 'TXN_001',
					fort_id: 'FORT-6',
					transaction_status: '13',
					transaction_code: '13051',
					transaction_message: 'Insufficient funds',
					status: '12',
				},
			});

			const res = await client.statusCheck('REQ11', { ...baseOrder, callbackdata: {} }, credential);

			const [, params] = axios.post.mock.calls[0];
			expect(params.query_command).toBe('CHECK_STATUS');
			expect(params.merchant_reference).toBe('TXN_001');
			expect(params.signature).toBe(payfortSign(params, credential.SHA_REQUEST_PHRASE));

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('13');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '13051',
					failure_message: 'Insufficient funds',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns STATUS_CHECK_ERROR when the query throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('boom'));
			const res = await client.statusCheck('REQ12', { ...baseOrder, callbackdata: {} }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
		});
	});

	describe('refund', () => {
		it('posts a signed REFUND command with the converted minor-unit amount', async () => {
			convertRefundAmount.mockReturnValueOnce(5555);
			axios.post.mockResolvedValueOnce({
				data: { status: '06', fort_id: 'FORT-R1', response_message: 'Success' },
			});

			const order = { ...baseOrder, temp_order_id: 'FORT-1' };
			const res = await client.refund('REQ13', order, credential, 5555);

			const [, params, cfg] = axios.post.mock.calls[0];
			expect(params.command).toBe('REFUND');
			expect(params.fort_id).toBe('FORT-1');
			expect(params.amount).toBe(5555);
			expect(params.signature).toBe(payfortSign(params, credential.SHA_REQUEST_PHRASE));
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: 'Refund', type: 'SL' }));

			expect(res).toEqual({
				success: true,
				status_code: '06',
				refundid: 'FORT-R1',
				raw_response: { status: '06', fort_id: 'FORT-R1', response_message: 'Success' },
			});
		});

		it('returns a normalized failure when PayFort declines the refund', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: '07', response_code: '07666', response_message: 'Refund failed' },
			});

			const res = await client.refund('REQ14', { ...baseOrder, temp_order_id: 'FORT-1' }, credential, 100);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('07');
			expect(res.message).toBe('Refund failed');
		});
	});

	describe('webhook', () => {
		it('accepts a correctly signed feedback and emits failure fields on a decline', async () => {
			const body = signedResponse(
				{
					merchant_reference: 'TXN_001',
					fort_id: 'FORT-W1',
					status: '13',
					response_code: '13051',
					response_message: 'Insufficient funds',
				},
				credential.SHA_RESPONSE_PHRASE
			);

			const res = await client.webhook({ body }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('13');
			expect(res.data.payment_id).toBe('FORT-W1');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects an unsigned feedback as OUR_END SIGNATURE_MISMATCH', async () => {
			const res = await client.webhook({ body: { status: '14' } }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
		});
	});
});
