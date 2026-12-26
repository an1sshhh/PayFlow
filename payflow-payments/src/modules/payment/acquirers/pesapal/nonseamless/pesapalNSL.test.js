const { PesapalNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type } = require('../../acqNames.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('PesapalNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PESAPAL-NSL';
	const credential = {
		CONSUMER_KEY: 'ck_test',
		CONSUMER_SECRET: 'cs_test',
		IPN_ID: 'ipn-uuid-1',
		BASE_URL: 'https://cybqa.pesapal.com/pesapalv3',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'kes',
		amount: 1500.5,
		desc: 'Test order',
		customer_email: 'jd@example.com',
		customer_mobile: '254700000000',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new PesapalNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates, submits the order and redirects to redirect_url', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } }).mockResolvedValueOnce({
				data: { order_tracking_id: 'OTID-1', redirect_url: 'https://cybqa.pesapal.com/iframe/OTID-1' },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(axios.post).toHaveBeenNthCalledWith(
				1,
				`${credential.BASE_URL}/api/Auth/RequestToken`,
				{ consumer_key: credential.CONSUMER_KEY, consumer_secret: credential.CONSUMER_SECRET },
				expect.any(Object)
			);
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				`${credential.BASE_URL}/api/Transactions/SubmitOrderRequest`,
				expect.objectContaining({
					id: order.trans_id,
					currency: 'KES',
					amount: Number(order.amount),
					notification_id: credential.IPN_ID,
					callback_url: `https://merchant.example.com/core/payment/response/${order._id}`,
				}),
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer BEARER-1' }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'OTID-1' });
			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://cybqa.pesapal.com/iframe/OTID-1');
			expect(res.render_data.form_fields).toEqual({ order_tracking_id: 'OTID-1' });
			expect(res.acquirer_type).toBe(`${AcqName.pesapal}_${Type.nonseamless}`);
		});

		it('fails with OUR_END failure_reason when credentials are missing (no API call)', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, { CONSUMER_KEY: 'ck_test' });

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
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
		});

		it('classifies a SubmitOrderRequest rejection as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } }).mockResolvedValueOnce({
				data: { error: { error_type: 'api_error', code: 'PES-400', message: 'Invalid notification id' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'PES-400',
						message: 'Invalid notification id',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('maps Completed (status_code 1) to success and records the confirmation code', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					status_code: 1,
					payment_status_description: 'Completed',
					confirmation_code: 'CONF-1',
					merchant_reference: order.trans_id,
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			const ord = { ...order, temp_order_id: 'OTID-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.BASE_URL}/api/Transactions/GetTransactionStatus?orderTrackingId=OTID-1`,
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer BEARER-1' }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'CONF-1' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Completed');
			expect(res.data.payment_id).toBe('CONF-1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies Failed (status_code 2) as ACQUIRER with the error detail', async () => {
			axios.post.mockResolvedValueOnce({ data: { token: 'BEARER-1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					status_code: 2,
					payment_status_description: 'Failed',
					confirmation_code: 'CONF-2',
					error: { error_type: 'payment_error', code: 'PES-05', message: 'Insufficient funds' },
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			const ord = { ...order, temp_order_id: 'OTID-2' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('PES-05');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END failure when no tracking id is available (no API call)', async () => {
			const ord = { ...order, callbackdata: {} };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.get).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
		});
	});
});
