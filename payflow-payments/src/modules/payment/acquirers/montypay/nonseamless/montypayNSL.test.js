const crypto = require('crypto');

const { MontypayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

/** Mirrors the client's assumed MontyPay hash chain (md5 -> sha1 -> upper -> base64). */
function expectedOrderHash(number, amount, currency, description, password) {
	const md5Hex = crypto
		.createHash('md5')
		.update(`${number}${amount}${currency}${description}${password}`)
		.digest('hex');
	const sha1Hex = crypto.createHash('sha1').update(md5Hex.toLowerCase()).digest('hex');
	return Buffer.from(sha1Hex.toUpperCase()).toString('base64');
}

describe('MontypayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-MP-NSL';
	const credential = {
		MERCHANT_KEY: 'mk_test_123',
		PASSWORD: 'pass_secret',
		BASE_URL: 'https://checkout.montypay.com',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 499,
		desc: 'Order description',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '971500000000',
		billing_details: { country: 'JO', city: 'Amman', address: 'Street 1', zip: '11118' },
	};

	beforeEach(() => {
		client = new MontypayNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the hosted page and signs the session payload', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'SES-1', redirect_url: 'https://checkout.montypay.com/pay/SES-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.montypay.com/pay/SES-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'SES-1' });

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://checkout.montypay.com/api/v1/session');
			expect(payload.merchant_key).toBe(credential.MERCHANT_KEY);
			expect(payload.operation).toBe('purchase');
			expect(payload.order).toEqual({
				number: 'TXN-1',
				amount: '499.00',
				currency: 'USD',
				description: 'Order description',
			});
			expect(payload.success_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(payload.hash).toBe(expectedOrderHash('TXN-1', '499.00', 'USD', 'Order description', credential.PASSWORD));
			expect(JSON.stringify(payload)).not.toContain(credential.PASSWORD);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_KEY: '', PASSWORD: '' });

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies an acquirer rejection when no hosted page URL is returned', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'declined', decline_reason: 'Amount not allowed', decline_reason_code: '13' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '13', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a settled payment and records the payment id', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'success', payment_id: 'PAY-1', order: { number: 'TXN-1' } },
			});
			const ord = { ...order, temp_order_id: 'SES-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_id).toBe('PAY-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'PAY-1' });

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://checkout.montypay.com/api/v1/status');
			expect(payload.payment_id).toBe('SES-1');
			expect(payload.hash).toBe(expectedOrderHash('TXN-1', '499.00', 'USD', 'Order description', credential.PASSWORD));
		});

		it('classifies a declined payment as ACQUIRER with the decline reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'declined',
					payment_id: 'PAY-2',
					decline_reason: 'Insufficient funds',
					decline_reason_code: '51',
				},
			});
			const ord = { ...order, temp_order_id: 'SES-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('declined');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('does not emit failure fields for a pending payment', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'pending', payment_id: 'PAY-3' } });
			const ord = { ...order, temp_order_id: 'SES-3' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
		});
	});

	describe('webhook', () => {
		it('verifies a callback signed with the order hash and classifies a decline', async () => {
			const body = {
				payment_id: 'PAY-4',
				order_number: 'TXN-1',
				order_amount: '499.00',
				order_currency: 'USD',
				order_description: 'Order description',
				status: 'declined',
				decline_reason: 'Do not honour',
				decline_reason_code: '05',
			};
			body.hash = expectedOrderHash('TXN-1', '499.00', 'USD', 'Order description', credential.PASSWORD);

			const res = await client.webhook(reqId, body, credential);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.payment_id).toBe('PAY-4');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
		});

		it('rejects a tampered hash', async () => {
			const res = await client.webhook(
				reqId,
				{ payment_id: 'PAY-5', order_number: 'TXN-1', status: 'success', hash: 'deadbeef' },
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
		});
	});

	describe('refund', () => {
		it('posts a signed refund and returns success on acceptance', async () => {
			axios.post.mockResolvedValueOnce({ data: { result: 'accepted', payment_id: 'PAY-1' } });
			const ord = { ...order, acquirer_transaction_id: 'PAY-1' };

			const res = await client.refund(reqId, ord, credential, 100);

			expect(res.success).toBe(true);
			expect(res.refundid).toBe('PAY-1');
			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://checkout.montypay.com/api/v1/refund');
			expect(payload.payment_id).toBe('PAY-1');
			expect(payload.amount).toBe('100.00');
			expect(payload.hash).toEqual(expect.any(String));
		});
	});
});
