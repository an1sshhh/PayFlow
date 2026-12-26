const crypto = require('crypto');

const { NganluongNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

const md5 = (value) => crypto.createHash('md5').update(value).digest('hex');

describe('NganluongNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-NL-NSL';
	const credential = {
		MERCHANT_ID: '12345',
		MERCHANT_PASSWORD: 'nl_secret',
		RECEIVER_EMAIL: 'merchant@example.vn',
		BASE_URL: 'https://sandbox.nganluong.vn:8088',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'VND',
		amount: 150000.4,
		customer_email: 'buyer@example.vn',
		customer_first_name: 'Nguyen',
		customer_last_name: 'Van A',
		customer_mobile: '0900000000',
		temp_order_id: '',
	};

	beforeEach(() => {
		client = new NganluongNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to checkout_url on error_code 00 (URL-encoded response)', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'error_code=00&token=TOK-1&checkout_url=https%3A%2F%2Fsandbox.nganluong.vn%3A8088%2Fcheckout%2FTOK-1',
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://sandbox.nganluong.vn:8088/checkout/TOK-1');
			expect(res.render_data.method).toBe('GET');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TOK-1' });

			// Request goes to the sandbox checkout endpoint, form-urlencoded, with
			// the MD5'd merchant password and an integer VND amount.
			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://sandbox.nganluong.vn:8088/checkout/version_3/index.php');
			const params = new URLSearchParams(body);
			expect(params.get('function')).toBe('SetExpressCheckout');
			expect(params.get('version')).toBe('3.1');
			expect(params.get('merchant_id')).toBe('12345');
			expect(params.get('merchant_password')).toBe(md5('nl_secret'));
			expect(params.get('total_amount')).toBe('150000');
			expect(params.get('currency')).toBe('vnd');
			expect(params.get('order_code')).toBe('TXN-1');
			expect(params.get('receiver_email')).toBe('merchant@example.vn');
			expect(params.get('return_url')).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(params.get('notify_url')).toBe('https://merchant.example.com/core/acquirer_webhook/nganluong');
			expect(params.get('buyer_fullname')).toBe('Nguyen Van A');
		});

		it('parses an XML success response defensively', async () => {
			axios.post.mockResolvedValueOnce({
				data:
					'<result><error_code>00</error_code><token><![CDATA[TOK-2]]></token>' +
					'<checkout_url><![CDATA[https://www.nganluong.vn/checkout/TOK-2]]></checkout_url></result>',
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_data.action_url).toBe('https://www.nganluong.vn/checkout/TOK-2');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TOK-2' });
		});

		it('fails with OUR_END failure_reason when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', MERCHANT_PASSWORD: '' });

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('MISSING_CREDENTIALS');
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

		it('classifies an acquirer rejection (non-00 error_code) as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: 'error_code=06&description=Invalid+receiver+email' });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('06');
			expect(res.failure_message).toBe('Invalid receiver email');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '06', step: 'CREATE_ORDER' }) }
			);
		});

		it('classifies a network exception as OUR_END', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('statusCheck', () => {
		const paidOrder = { ...order, temp_order_id: 'TOK-1' };

		it('returns CAPTURED for transaction_status 00', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'error_code=00&transaction_status=00&transaction_id=NL-123&order_code=TXN-1',
			});

			const res = await client.statusCheck(reqId, paidOrder, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('NL-123');
			expect(res.data.raw_response).toEqual(expect.objectContaining({ transaction_status: '00' }));
			expect(res.data.failure_source).toBeUndefined();

			const params = new URLSearchParams(axios.post.mock.calls[0][1]);
			expect(params.get('function')).toBe('GetTransactionDetail');
			expect(params.get('token')).toBe('TOK-1');
			expect(params.get('merchant_password')).toBe(md5('nl_secret'));
		});

		it('classifies a failed transaction_status as ACQUIRER with the acquirer description', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'error_code=00&transaction_status=02&transaction_id=NL-124&order_code=TXN-1&description=Insufficient+funds',
			});

			const res = await client.statusCheck(reqId, paidOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAIL');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('02');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('reports PENDING without failure fields for transaction_status 01', async () => {
			axios.post.mockResolvedValueOnce({ data: 'error_code=00&transaction_status=01&order_code=TXN-1' });

			const res = await client.statusCheck(reqId, paidOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('PENDING');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a failed lookup (non-00 error_code) at the STATUS_CHECK step', async () => {
			axios.post.mockResolvedValueOnce({ data: 'error_code=12&description=Token+not+found' });

			const res = await client.statusCheck(reqId, paidOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('12');
			expect(res.data.failure_step).toBe('STATUS_CHECK');
		});

		it('returns OUR_END failure when the checkout token is missing (no acquirer call)', async () => {
			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAIL');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_TRANSACTION_TOKEN');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('verifies via GetTransactionDetail refetch and reports CAPTURED', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'error_code=00&transaction_status=00&transaction_id=NL-200&order_code=TXN-1',
			});

			const res = await client.webhook(reqId, { token: 'TOK-1', transaction_status: '00' }, credential);

			expect(res.success).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(res.data.payment_id).toBe('NL-200');
			expect(res.data.token).toBe('TOK-1');
		});

		it('classifies a customer cancellation as USER on a failed webhook', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'error_code=00&transaction_status=03&order_code=TXN-1&description=Customer+cancelled+the+transaction',
			});

			const res = await client.webhook(reqId, { token: 'TOK-1' }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAIL');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('rejects webhook data without a token', async () => {
			const res = await client.webhook(reqId, { transaction_status: '00' }, credential);

			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('reports REFUND_NOT_SUPPORTED', async () => {
			const res = await client.refund(reqId, order, credential, 10000);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NOT_SUPPORTED');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
