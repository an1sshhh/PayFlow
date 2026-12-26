const crypto = require('crypto');

const { RapydSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => amt / 100),
}));

const WEBHOOK_PATH = '/core/acquirer_webhook/rapyd';

describe('RapydSeamlessClient', () => {
	let client;
	const reqId = 'REQ-RAPYD-SL';

	const credential = {
		ACCESS_KEY: 'access_abc',
		SECRET_KEY: 'secret_xyz',
		BASE_URL: 'https://sandboxapi.rapyd.net',
		COUNTRY: 'US',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'usd',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		billing_details: { address: { country: 'US' } },
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new RapydSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render (no API call)', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.success).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('CLO + paid -> redirects to our response handler and saves temp_order_id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { data: { id: 'payment_1', status: 'CLO', paid: true } },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'payment_1' });
			expect(res).toEqual({
				success: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID_1',
				status: 'CLO',
			});

			// Signed request: body is the exact string signed; secret is never sent.
			const [url, sentBody, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandboxapi.rapyd.net/v1/payments');
			expect(typeof sentBody).toBe('string');
			expect(config.headers.access_key).toBe(credential.ACCESS_KEY);
			expect(config.headers.signature).toEqual(expect.any(String));
			expect(config.headers.salt).toEqual(expect.any(String));
			expect(config.headers.timestamp).toEqual(expect.any(String));
			expect(JSON.stringify(config.headers)).not.toContain(credential.SECRET_KEY);
			expect(config.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));

			// Body maps amount (major units), method type, expiry, and PAN fields.
			const body = JSON.parse(sentBody);
			expect(body.amount).toBe(123.45);
			expect(body.currency).toBe('USD');
			expect(body.capture).toBe(true);
			expect(body.payment_method.type).toBe('us_visa_card');
			expect(body.payment_method.fields.expiration_month).toBe('12');
			expect(body.payment_method.fields.expiration_year).toBe('30');
			expect(body.payment_method.fields.number).toBe('4242424242424242');
		});

		it('ACT + redirect_url -> returns POST_FORM 3DS action_url', async () => {
			axios.post.mockResolvedValueOnce({
				data: { data: { id: 'payment_2', status: 'ACT', redirect_url: 'https://3ds.rapyd/redirect' } },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'payment_2' });
			expect(res).toEqual({
				success: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://3ds.rapyd/redirect',
				status: 'ACT',
			});
		});

		it('uses `us_visa_card` for a Visa card in the US (no credit/debit prefix)', async () => {
			axios.post.mockResolvedValueOnce({ data: { data: { id: 'payment_2b', status: 'CLO', paid: true } } });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder(reqId, baseOrder, {}, credential);

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.payment_method.type).toBe('us_visa_card');
		});

		it('uses `in_credit_mastercard_card` for a Mastercard in India', async () => {
			const inOrder = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: {
						card_number: '5531886652142950',
						exp_date: '12/30',
						card_cvv: '123',
						card_holder_name: 'A B',
					},
				},
			};
			axios.post.mockResolvedValueOnce({ data: { data: { id: 'payment_in1', status: 'CLO', paid: true } } });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder(reqId, inOrder, {}, { ...credential, COUNTRY: 'IN' });

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.payment_method.type).toBe('in_credit_mastercard_card');
		});

		it('uses `in_credit_visa_card` for a Visa card in India', async () => {
			const inOrder = {
				...baseOrder,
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
			axios.post.mockResolvedValueOnce({ data: { data: { id: 'payment_in2', status: 'CLO', paid: true } } });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder(reqId, inOrder, {}, { ...credential, COUNTRY: 'IN' });

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.payment_method.type).toBe('in_credit_visa_card');
		});

		it('uses `in_amex_card` for an Amex in India', async () => {
			const inOrder = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: {
						card_number: '378282246310005',
						exp_date: '12/30',
						card_cvv: '123',
						card_holder_name: 'A B',
					},
				},
			};
			axios.post.mockResolvedValueOnce({ data: { data: { id: 'payment_in3', status: 'CLO', paid: true } } });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder(reqId, inOrder, {}, { ...credential, COUNTRY: 'IN' });

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.payment_method.type).toBe('in_amex_card');
		});

		it('uses `us_visa_card` even when CARD_METHOD_TYPE is set — dynamic detection wins', async () => {
			axios.post.mockResolvedValueOnce({ data: { data: { id: 'payment_2c', status: 'CLO', paid: true } } });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			// CARD_METHOD_TYPE is set to 'ae_mastercard_card' but the test card
			// 4242424242424242 is a Visa (starts with 4) → the type should be
			// 'us_visa_card', NOT 'ae_mastercard_card'.
			await client.createOrder(reqId, baseOrder, {}, { ...credential, CARD_METHOD_TYPE: 'ae_mastercard_card' });

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.payment_method.type).toBe('us_visa_card');
			expect(body.payment_method.type).not.toBe('ae_mastercard_card');
		});

		it('ERR -> persists ACQUIRER failure_reason and renders an error', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					data: {
						id: 'payment_3',
						status: 'ERR',
						paid: false,
						failure_code: '51',
						failure_message: 'Insufficient funds',
					},
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toBe('Insufficient funds');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '51',
						message: 'Insufficient funds',
						step: 'AUTHORIZATION',
					}),
				}
			);
		});

		it('classifies a Rapyd error envelope exception as ACQUIRER', async () => {
			const err = new Error('Invalid currency');
			err.response = { status: 400, data: { status: { error_code: 'INVALID_CURRENCY', message: 'Invalid currency' } } };
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_CURRENCY',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a bare network exception as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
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
		it('returns normalized success payload for a CLO/paid payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'payment_1' };
			const payment = { id: 'payment_1', status: 'CLO', paid: true, merchant_reference_id: 'TXN_001' };
			axios.get.mockResolvedValueOnce({ data: { data: payment } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://sandboxapi.rapyd.net/v1/payments/payment_1',
				expect.objectContaining({
					headers: expect.objectContaining({ access_key: credential.ACCESS_KEY }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CLO');
			expect(res.data.payment_id).toBe('payment_1');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('fails when temp_order_id is missing (no API call)', async () => {
			const res = await client.statusCheck(reqId, { ...baseOrder }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(axios.get).not.toHaveBeenCalled();
		});

		it('returns flat failure_* fields on a REJ payment (ACQUIRER, AUTHORIZATION)', async () => {
			const order = { ...baseOrder, temp_order_id: 'payment_2' };
			axios.get.mockResolvedValueOnce({
				data: {
					data: {
						id: 'payment_2',
						status: 'REJ',
						paid: false,
						failure_code: '05',
						failure_message: 'Do not honour',
						merchant_reference_id: 'TXN_001',
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REJ');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '05',
					failure_message: 'Do not honour',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields on a pending ACT payment', async () => {
			const order = { ...baseOrder, temp_order_id: 'payment_3' };
			axios.get.mockResolvedValueOnce({ data: { data: { id: 'payment_3', status: 'ACT', paid: false } } });

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('refund', () => {
		it('posts a refund with converted (major-unit) amount and signed headers', async () => {
			const order = { ...baseOrder, temp_order_id: 'payment_1' };
			convertRefundAmount.mockReturnValueOnce(55.55);
			axios.post.mockResolvedValueOnce({ data: { data: { id: 'refund_1', status: 'CLO' } } });

			const res = await client.refund(reqId, order, credential, 5555);

			const [url, sentBody, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandboxapi.rapyd.net/v1/refunds');
			const body = JSON.parse(sentBody);
			expect(body.payment).toBe('payment_1');
			expect(body.amount).toBe(55.55);
			expect(config.headers.signature).toEqual(expect.any(String));
			expect(config.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'CLO',
				refundid: 'refund_1',
				raw_response: { id: 'refund_1', status: 'CLO' },
			});
		});

		it('returns normalized error on failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'payment_9' };
			const err = new Error('Refund rejected');
			err.response = { status: 400, data: { status: { message: 'Refund rejected' } } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, order, credential, 10);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund rejected');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		const signWebhook = (rawBody, salt, timestamp) => {
			const toSign = `${WEBHOOK_PATH}${salt}${timestamp}${credential.ACCESS_KEY}${credential.SECRET_KEY}${rawBody}`;
			const hex = crypto.createHmac('sha256', credential.SECRET_KEY).update(toSign).digest('hex');
			return Buffer.from(hex).toString('base64');
		};

		it('verifies a valid signature and reports a paid payment as success', async () => {
			const body = {
				type: 'PAYMENT_COMPLETED',
				data: { id: 'payment_1', status: 'CLO', paid: true, merchant_reference_id: 'TXN_001' },
			};
			const rawBody = JSON.stringify(body);
			const salt = 'a1b2c3d4';
			const timestamp = '1700000000';
			const signature = signWebhook(rawBody, salt, timestamp);

			const res = await client.webhook({ headers: { signature, salt, timestamp }, rawBody, body, credential });

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('payment_1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a tampered signature', async () => {
			const body = { type: 'PAYMENT_COMPLETED', data: { id: 'payment_1', status: 'CLO', paid: true } };
			const rawBody = JSON.stringify(body);

			const res = await client.webhook({
				headers: { signature: 'deadbeef', salt: 'a1b2c3d4', timestamp: '1700000000' },
				rawBody,
				body,
				credential,
			});

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});
});
