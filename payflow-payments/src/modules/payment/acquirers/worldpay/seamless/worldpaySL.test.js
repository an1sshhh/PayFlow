const { WorldpaySeamlessClient } = require('./index.js');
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
	convertRefundAmount: jest.fn((amt) => Math.round(amt * 100)),
}));

describe('WorldpaySeamlessClient', () => {
	let client;

	const credential = {
		USERNAME: 'user',
		PASSWORD: 'pass',
		ENTITY: 'default',
		ORDER_URL: 'https://try.access.worldpay.com/payments/authorizations',
		STATUS_URL: 'https://try.access.worldpay.com/payments/events',
		REFUND_URL: 'https://try.access.worldpay.com/payments/refunds',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 200,
		curr_code: 'AED',
		customer_email: 'a@example.com',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		desc: 'Test Pay',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '03/30',
				card_cvv: '737',
				card_holder_name: 'John Doe',
			},
		},
	};

	beforeEach(() => {
		client = new WorldpaySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI' } };
			const res = await client.createOrder('REQ0', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
		});

		it('redirects the shopper on a 3DS challenged outcome', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				outcome: '3dsChallenged',
				_links: {
					'payments:events': { href: 'https://try.access.worldpay.com/payments/events/PAY_1' },
					'payments:3dsChallenge': { href: 'https://secure.worldpay.com/3ds/PAY_1' },
				},
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ temp_order_id: 'https://try.access.worldpay.com/payments/events/PAY_1' }
			);
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://secure.worldpay.com/3ds/PAY_1',
			});
		});

		it('sends a minor-unit amount and card/plain paymentInstrument', async () => {
			const sp = jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				outcome: 'authorized',
				_links: { 'payments:events': { href: 'https://try.access.worldpay.com/payments/events/PAY_2' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const req = sp.mock.calls[0][0];
			expect(req.instruction.value).toEqual({ currency: 'AED', amount: 20000 });
			expect(req.instruction.paymentInstrument.type).toBe('card/plain');
			expect(req.instruction.paymentInstrument.cardExpiryDate).toEqual({ month: 3, year: 2030 });
			expect(req.transactionReference).toBe('TXN_001');
			expect(req.merchant.entity).toBe('default');
		});

		it('routes an authorized outcome to the response handler', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				outcome: 'authorized',
				_links: { self: { href: 'https://try.access.worldpay.com/payments/events/PAY_3' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('persists ACQUIRER failure_reason on a refused outcome', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				outcome: 'refused',
				description: 'Insufficient funds',
				refusalCode: '51',
				_links: { self: { href: 'https://try.access.worldpay.com/payments/events/PAY_4' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '51',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a 3DS refusal with step 3DS', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				outcome: 'refused',
				description: '3DS authentication failed',
				refusalCode: '11',
				_links: { self: { href: 'https://try.access.worldpay.com/payments/events/PAY_5' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenLastCalledWith(
				{ _id: baseOrder._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '11', step: '3DS' }) }
			);
		});

		it('persists OUR_END failure_reason on a Worldpay error body', async () => {
			const err = new Error('Bad request');
			err.response = {
				status: 400,
				data: { errorName: 'bodyDoesNotMatchSchema', message: 'Invalid request' },
			};
			jest.spyOn(client, 'createPayment').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'bodyDoesNotMatchSchema',
						message: 'Invalid request',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createPayment', () => {
		it('posts JSON body with HTTP Basic auth and Worldpay media type', async () => {
			axios.post.mockResolvedValueOnce({ data: { outcome: 'authorized' } });

			const res = await client.createPayment({ transactionReference: 'TXN_001' }, credential);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe(credential.ORDER_URL);
			expect(body).toEqual({ transactionReference: 'TXN_001' });
			expect(cfg.headers.Authorization).toBe('Basic ' + Buffer.from('user:pass').toString('base64'));
			expect(cfg.headers['Content-Type']).toBe('application/vnd.worldpay.payments-v7+json');
			expect(cfg.headers.Accept).toBe('application/vnd.worldpay.payments-v7+json');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
			expect(res).toEqual({ outcome: 'authorized' });
		});
	});

	describe('statusCheck', () => {
		it('returns normalized success payload from the stored events link', async () => {
			const order = { ...baseOrder, temp_order_id: 'https://try.access.worldpay.com/payments/events/PAY_1' };
			axios.get.mockResolvedValueOnce({ data: { lastEvent: 'Authorized', transactionReference: 'TXN_001' } });

			const res = await client.statusCheck('REQ7', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://try.access.worldpay.com/payments/events/PAY_1',
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Authorized');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns ACQUIRER failure_* fields on a Refused event', async () => {
			const order = { ...baseOrder, temp_order_id: 'PAY_2' };
			axios.get.mockResolvedValueOnce({
				data: { lastEvent: 'Refused', transactionReference: 'TXN_001', description: 'Do not honor' },
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}/PAY_2`,
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_message: 'Do not honor',
					failure_step: 'AUTHORIZATION',
				})
			);
		});
	});

	describe('refund', () => {
		it('posts a minor-unit refund against the payment reference', async () => {
			const order = { ...baseOrder, acquirer_transaction_id: 'PAY_1' };
			convertRefundAmount.mockReturnValueOnce(20000);
			axios.post.mockResolvedValueOnce({ data: { outcome: 'sentForRefund', refundId: 'RF_1' } });

			const res = await client.refund('REQ9', order, credential, 200);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe(credential.REFUND_URL);
			expect(body.value).toEqual({ currency: 'AED', amount: 20000 });
			expect(res).toEqual({
				success: true,
				status_code: 'sentForRefund',
				refundid: 'RF_1',
				raw_response: { outcome: 'sentForRefund', refundId: 'RF_1' },
			});
		});

		it('returns error when the payment reference cannot be resolved', async () => {
			const res = await client.refund('REQ10', { ...baseOrder }, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/payment reference/);
		});
	});

	describe('webhook', () => {
		it('normalizes a successful Authorized event', async () => {
			const body = {
				eventId: 'EV_1',
				eventTimestamp: '2026-07-06T00:00:00Z',
				eventDetails: { type: 'Authorized', transactionReference: 'TXN_001' },
			};
			const res = await client.webhook({ body });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Authorized');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on a Refused event', async () => {
			const body = {
				eventId: 'EV_2',
				eventDetails: { type: 'Refused', transactionReference: 'TXN_001', description: 'Do not honor' },
			};
			const res = await client.webhook({ body });
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_message: 'Do not honor',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
