const crypto = require('crypto');

const { MontypaySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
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

describe('MontypaySeamlessClient', () => {
	let client;
	const reqId = 'REQ-MP-SL';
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
		payment_method_details: {
			type: 'CARD',
			card_details: { card_number: '4111111111111111', exp_date: '12/28', card_cvv: '123' },
		},
	};

	beforeEach(() => {
		client = new MontypaySeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment methods without calling MontyPay', async () => {
			const ord = { ...order, payment_method_details: { type: 'UPI' } };

			const res = await client.createOrder(reqId, ord, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('hands back to the response handler on a synchronous success', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'success', payment_id: 'PAY-9' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PAY-9' });

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://checkout.montypay.com/api/v1/payment');
			expect(payload.card).toEqual({
				number: '4111111111111111',
				expiry_month: '12',
				expiry_year: '2028',
				cvv: '123',
				holder: 'John Doe',
			});
			expect(payload.hash).toBe(expectedOrderHash('TXN-1', '499.00', 'USD', 'Order description', credential.PASSWORD));
		});

		it('redirects the customer when MontyPay requires 3DS', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'redirect', payment_id: 'PAY-3', redirect_url: 'https://acs.example.com/3ds' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.method).toBe('get');
			expect(res.action_url).toBe('https://acs.example.com/3ds');
		});

		it('persists an ACQUIRER failure_reason on a synchronous decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'declined',
					payment_id: 'PAY-4',
					decline_reason: 'Do not honour',
					decline_reason_code: '05',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '05',
						message: 'Do not honour',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists an OUR_END failure_reason on a network exception', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a settled payment', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'settled', payment_id: 'PAY-1' } });
			const ord = { ...order, temp_order_id: 'PAY-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('settled');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a declined payment as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'declined', payment_id: 'PAY-2', decline_reason: 'Expired card', decline_reason_code: '54' },
			});
			const ord = { ...order, temp_order_id: 'PAY-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('54');
			expect(res.data.failure_message).toBe('Expired card');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});
	});

	describe('refund', () => {
		it('posts a signed refund via convertRefundAmount and returns success', async () => {
			axios.post.mockResolvedValueOnce({ data: { result: 'accepted', payment_id: 'PAY-1' } });
			const ord = { ...order, acquirer_transaction_id: 'PAY-1' };

			const res = await client.refund(reqId, ord, credential, 100);

			expect(res.success).toBe(true);
			expect(res.refundid).toBe('PAY-1');
			expect(convertRefundAmount).toHaveBeenCalledWith(100, 'MONTYPAY', 'SL');

			const [url, payload] = axios.post.mock.calls[0];
			expect(url).toBe('https://checkout.montypay.com/api/v1/refund');
			expect(payload.amount).toBe('100.00');
			expect(payload.hash).toEqual(expect.any(String));
		});
	});
});
