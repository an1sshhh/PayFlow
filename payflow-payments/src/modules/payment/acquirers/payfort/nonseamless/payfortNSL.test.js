const crypto = require('crypto');

const { PayfortNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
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

describe('PayfortNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PF-NSL';

	const credential = {
		MERCHANT_IDENTIFIER: 'MerchantID1',
		ACCESS_CODE: 'AccessCode1',
		SHA_REQUEST_PHRASE: 'REQ_PHRASE',
		SHA_RESPONSE_PHRASE: 'RESP_PHRASE',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'AED',
		amount: 499.0,
		customer_email: 'jd@example.com',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PayfortNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns a post_form render with a valid signature over all form fields', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.type).toBe('POST_FORM');
			expect(res.render_data.method).toBe('POST');
			expect(res.render_data.action_url).toBe('https://sbcheckout.payfort.com/FortAPI/paymentPage');

			const ff = res.render_data.form_fields;
			expect(ff.command).toBe('PURCHASE');
			expect(ff.access_code).toBe(credential.ACCESS_CODE);
			expect(ff.merchant_identifier).toBe(credential.MERCHANT_IDENTIFIER);
			expect(ff.merchant_reference).toBe(order.trans_id);
			expect(ff.amount).toBe(49900); // minor units (AED x100)
			expect(ff.currency).toBe('AED');
			expect(ff.language).toBe('en');
			expect(ff.customer_email).toBe(order.customer_email);
			expect(ff.return_url).toBe('https://merchant.example.com/core/payment/response/OID-1');

			// Recompute the signature over the exact posted fields — it must match.
			expect(ff.signature).toBe(payfortSign(ff, credential.SHA_REQUEST_PHRASE));
		});

		it('uses the production redirection URL when IS_LIVE is set and honours a URL override', async () => {
			const live = await client.createOrder(reqId, order, null, { ...credential, IS_LIVE: true });
			expect(live.render_data.action_url).toBe('https://checkout.payfort.com/FortAPI/paymentPage');

			const overridden = await client.createOrder(reqId, order, null, { ...credential, URL: 'https://custom.example' });
			expect(overridden.render_data.action_url).toBe('https://custom.example');
		});

		it('converts 3-decimal currencies with a x1000 factor', async () => {
			const res = await client.createOrder(reqId, { ...order, curr_code: 'KWD', amount: 12.345 }, null, credential);
			expect(res.render_data.form_fields.amount).toBe(12345);
		});

		it('fails with configuration error if required creds are missing and persists OUR_END failure_reason', async () => {
			const res = await client.createOrder(reqId, order, null, { ACCESS_CODE: '', MERCHANT_IDENTIFIER: '' });

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/PayFort configuration error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						message: 'Missing required PayFort credentials',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('does not break the failure response if the failure_reason DB write throws', async () => {
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));
			const res = await client.createOrder(reqId, order, null, {});
			expect(res.success).toBe(false);
			expect(res.render_data.errormsg).toMatch(/PayFort configuration error/i);
		});
	});

	describe('statusCheck', () => {
		it('verifies the signed callback, updates acquirer_transaction_id and returns success on status 14', async () => {
			const cb = {
				command: 'PURCHASE',
				merchant_reference: order.trans_id,
				fort_id: 'FORT-123',
				amount: '49900',
				currency: 'AED',
				status: '14',
				response_code: '14000',
				response_message: 'Success',
			};
			cb.signature = payfortSign(cb, credential.SHA_RESPONSE_PHRASE);

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'FORT-123' });
			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: '14',
					payment_ref: order.trans_id,
					payment_id: 'FORT-123',
				})
			);
			expect(res.data.raw_response).toBeDefined();
			// Success must never emit failure classification fields.
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('classifies a declined callback as ACQUIRER with the PayFort response_code and message', async () => {
			const cb = {
				merchant_reference: order.trans_id,
				fort_id: 'FORT-456',
				status: '13',
				response_code: '13051',
				response_message: 'Insufficient funds',
			};
			cb.signature = payfortSign(cb, credential.SHA_RESPONSE_PHRASE);

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('13');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('13051');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a 3DS authentication failure with failure_step 3DS', async () => {
			const cb = {
				merchant_reference: order.trans_id,
				status: '13',
				response_code: '13064',
				response_message: '3-D Secure authentication failed',
			};
			cb.signature = payfortSign(cb, credential.SHA_RESPONSE_PHRASE);

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('rejects a tampered callback signature as OUR_END SIGNATURE_MISMATCH', async () => {
			const cb = {
				merchant_reference: order.trans_id,
				status: '14',
				response_code: '14000',
				response_message: 'Success',
			};
			cb.signature = payfortSign(cb, credential.SHA_RESPONSE_PHRASE);
			cb.status = '13'; // tamper after signing

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('falls back to a signed CHECK_STATUS query when there is no callback data', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					merchant_reference: order.trans_id,
					fort_id: 'FORT-789',
					transaction_status: '14',
					transaction_code: '14000',
					transaction_message: 'Success',
					status: '12',
				},
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			const [url, params, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://sbpaymentservices.payfort.com/FortAPI/paymentApi');
			expect(params.query_command).toBe('CHECK_STATUS');
			expect(params.merchant_reference).toBe(order.trans_id);
			expect(params.signature).toBe(payfortSign(params, credential.SHA_REQUEST_PHRASE));
			expect(cfg.metadata).toEqual(expect.objectContaining({ name: 'PAYFORT', type: 'NSL' }));

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('14');
			expect(res.data.payment_id).toBe('FORT-789');
		});

		it('returns ERROR with OUR_END failure fields when the status query throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});
	});

	describe('refund', () => {
		it('posts a signed REFUND command with the converted minor-unit amount', async () => {
			convertRefundAmount.mockReturnValueOnce(5555);
			axios.post.mockResolvedValueOnce({
				data: { status: '06', fort_id: 'FORT-R1', response_message: 'Success' },
			});

			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'FORT-123' }, credential, 5555);

			const [, params, cfg] = axios.post.mock.calls[0];
			expect(params.command).toBe('REFUND');
			expect(params.fort_id).toBe('FORT-123');
			expect(params.amount).toBe(5555);
			expect(params.signature).toBe(payfortSign(params, credential.SHA_REQUEST_PHRASE));
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: 'Refund' }));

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

			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: 'FORT-123' }, credential, 100);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('07');
			expect(res.message).toBe('Refund failed');
		});
	});

	describe('webhook', () => {
		it('accepts a correctly signed feedback and emits failure fields on a decline', async () => {
			const body = {
				merchant_reference: order.trans_id,
				fort_id: 'FORT-W1',
				status: '13',
				response_code: '13051',
				response_message: 'Insufficient funds',
			};
			body.signature = payfortSign(body, credential.SHA_RESPONSE_PHRASE);

			const res = await client.webhook({ body }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('13');
			expect(res.data.payment_id).toBe('FORT-W1');
			expect(res.data.payment_ref).toBe(order.trans_id);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects an unsigned/tampered feedback as OUR_END SIGNATURE_MISMATCH', async () => {
			const res = await client.webhook({ body: { status: '14', signature: 'bad' } }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
