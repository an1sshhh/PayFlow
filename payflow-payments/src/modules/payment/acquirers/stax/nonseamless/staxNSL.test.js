const { StaxNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('StaxNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-STAX-NSL';
	const credential = {
		API_KEY: 'stax_api_key_abc',
		BASE_URL: 'https://apidemo.fattlabs.com',
		PAY_URL_BASE: 'https://app.staxpayments.com/#/bill/',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'USD',
		amount: 49.99,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'jd@example.com',
		customer_mobile: '5551234567',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '5551234567' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new StaxNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates customer + invoice and redirects to the hosted bill page', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { id: 'CUST-1' } })
				.mockResolvedValueOnce({ data: { id: 'INV-1', status: 'SENT' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://app.staxpayments.com/#/bill/INV-1');
			expect(res.render_data.method).toBe('GET');
			expect(res.acquirer_type).toBe('STAX_NSL');
			expect(axios.post).toHaveBeenNthCalledWith(
				1,
				'https://apidemo.fattlabs.com/customer',
				expect.objectContaining({ firstname: 'John', lastname: 'Doe' }),
				expect.any(Object)
			);
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				'https://apidemo.fattlabs.com/invoice',
				expect.objectContaining({ customer_id: 'CUST-1', total: 49.99 }),
				expect.any(Object)
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'INV-1' });
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { API_KEY: '' });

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

		it('classifies an acquirer rejection as ACQUIRER when the invoice is not created', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { id: 'CUST-1' } })
				.mockResolvedValueOnce({ data: { message: 'The total must be at least 0.01.' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'The total must be at least 0.01.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a PAID invoice and records the transaction id', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'INV-1',
					status: 'PAID',
					paid: true,
					meta: { reference: 'TXN-1' },
					child_transactions: [{ id: 'TRX-1', success: true }],
				},
			});
			const ord = { ...order, temp_order_id: 'INV-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('TRX-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith('https://apidemo.fattlabs.com/invoice/INV-1', expect.any(Object));
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'TRX-1' });
		});

		it('classifies an ATTEMPTED invoice as an ACQUIRER decline with the gateway message', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'INV-1',
					status: 'ATTEMPTED',
					paid: false,
					child_transactions: [{ id: 'TRX-2', success: false, message: 'Insufficient funds' }],
				},
			});
			const ord = { ...order, temp_order_id: 'INV-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ATTEMPTED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('ATTEMPTED');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no invoice reference is present', async () => {
			const ord = { ...order, temp_order_id: undefined, callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('maps a PAID invoice webhook to success', async () => {
			const res = await client.webhook(
				reqId,
				{
					id: 'INV-1',
					status: 'PAID',
					paid: true,
					meta: { reference: 'TXN-1' },
					child_transactions: [{ id: 'TRX-1', success: true }],
				},
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PAID');
			expect(res.data.payment_id).toBe('TRX-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a VOID invoice webhook as USER at the WEBHOOK step', async () => {
			const res = await client.webhook(reqId, { id: 'INV-1', status: 'VOID', child_transactions: [] }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
