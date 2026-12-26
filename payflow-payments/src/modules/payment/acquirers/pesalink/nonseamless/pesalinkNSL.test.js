const { PesalinkNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

describe('PesalinkNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PESALINK-NSL';
	const credential = {
		BASE_URL: 'https://bankhost.example.co.ke',
		API_KEY: 'pk_test_secret',
		COLLECTING_ACCOUNT: '0110012345678',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 150,
		desc: 'Test order',
		customer_first_name: 'Jane',
		customer_last_name: 'Wanjiku',
		customer_mobile: '254712345678',
		temp_order_id: '',
	};

	beforeEach(() => {
		client = new PesalinkNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the hosted authorisation page when the bank host returns a redirect_url', async () => {
			axios.post.mockResolvedValueOnce({
				data: { reference: 'PL-REF-1', redirect_url: 'https://bankhost.example.co.ke/authorise/PL-REF-1' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.view_name).toBe('redirect');
			expect(res.render_data.action_url).toBe('https://bankhost.example.co.ke/authorise/PL-REF-1');
			expect(res.render_data.form_fields.reference).toBe('PL-REF-1');
			expect(res.acquirer_type).toBe('PESALINK_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PL-REF-1' });

			// Collection request: Bearer auth, KES 2dp amount, callback + narration.
			const [url, payload, options] = axios.post.mock.calls[0];
			expect(url).toBe('https://bankhost.example.co.ke/pesalink/collections');
			expect(options.headers.Authorization).toBe('Bearer pk_test_secret');
			expect(payload.reference).toBe('TXN-1');
			expect(payload.amount).toBe('150.00');
			expect(payload.currency).toBe('KES');
			expect(payload.payer).toEqual({ name: 'Jane Wanjiku', phone: '254712345678' });
			expect(payload.collecting_account).toBe('0110012345678');
			expect(payload.callback_url).toBe('https://merchant.example.com/core/acquirer_webhook/pesalink');
			expect(payload.narration).toBe('Test order');
		});

		it('renders the bank_transfer waiting view when there is no hosted page', async () => {
			axios.post.mockResolvedValueOnce({
				data: { reference: 'PL-REF-2', status: 'PENDING' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('bank_transfer');
			expect(res.render_data.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(res.render_data.form_fields).toEqual({
				message: 'Authorise the PesaLink transfer in your bank app',
				reference: 'PL-REF-2',
				collecting_account: '0110012345678',
			});
			expect(res.acquirer_type).toBe('PESALINK_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'PL-REF-2' });
		});

		it('fails closed with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { BASE_URL: '', API_KEY: 'pk' });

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
			expect(axios.get).not.toHaveBeenCalled();
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a response without a collection reference as a create-order failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'FAILED', error_message: 'Collecting account not enabled' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: 'Collecting account not enabled',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success on a SUCCESS collection status', async () => {
			axios.get.mockResolvedValueOnce({
				data: { reference: 'PL-REF-1', transaction_id: 'IPSL-99', status: 'SUCCESS' },
			});
			const ord = { ...order, temp_order_id: 'PL-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('IPSL-99');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://bankhost.example.co.ke/pesalink/collections/PL-REF-1',
				expect.objectContaining({ headers: { Authorization: 'Bearer pk_test_secret' } })
			);
		});

		it('classifies a FAILED collection status as ACQUIRER', async () => {
			axios.get.mockResolvedValueOnce({
				data: { reference: 'PL-REF-1', status: 'FAILED', error_message: 'Insufficient funds' },
			});
			const ord = { ...order, temp_order_id: 'PL-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('stays pending (no failure fields) on a PENDING collection status', async () => {
			axios.get.mockResolvedValueOnce({ data: { reference: 'PL-REF-1', status: 'PENDING' } });
			const ord = { ...order, temp_order_id: 'PL-REF-1' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('returns OUR_END failure when no collection reference is present (no acquirer call)', async () => {
			const ord = { ...order, temp_order_id: '' };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('captures the order on a SUCCESS callback', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });

			const res = await client.webhook({ reference: 'PL-REF-1', transaction_id: 'IPSL-99', status: 'SUCCESS' });

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('IPSL-99');
			expect(res.acqName).toBe('PESALINK_NSL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'PL-REF-1' },
				expect.objectContaining({ status: 'CAPTURED', acquirer_transaction_id: 'IPSL-99' }),
				{ new: true }
			);
		});

		it('fails the order with a USER failure_reason on a CANCELLED callback', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN-1' });

			const res = await client.webhook({ reference: 'PL-REF-1', status: 'CANCELLED' });

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'PL-REF-1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'USER',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});
	});

	describe('refund', () => {
		it('reports refund as not supported (no acquirer call)', async () => {
			const res = await client.refund(reqId, order, credential, 150);

			expect(res.success).toBe(false);
			expect(res.message).toContain('REFUND_NOT_SUPPORTED');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
