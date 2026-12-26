const { AirtelmoneyNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('AirtelmoneyNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-AM-NSL';
	const credential = {
		CLIENT_ID: 'client_abc',
		CLIENT_SECRET: 'secret_xyz',
		BASE_URL: 'https://openapiuat.airtel.africa',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 250,
		customer_mobile: '712345678',
		customer_email: 'jd@example.com',
	};

	beforeEach(() => {
		client = new AirtelmoneyNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('renders the airtel_push waiting view when the USSD push is accepted', async () => {
			// 1st post: OAuth token, 2nd post: collection request.
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok_1' } }).mockResolvedValueOnce({
				data: {
					status: { code: '200', success: true, message: 'SUCCESS' },
					data: { transaction: { id: 'TXN-1', status: 'TIP' } },
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('airtel_push');
			expect(res.render_data.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(res.render_data.form_fields.reference).toBe('TXN-1');
			expect(res.acquirer_type).toBe('AIRTELMONEY_NSL');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TXN-1' });

			// Collection request body: integer amount, KE/KES subscriber + txn.
			const [collectionUrl, collectionBody, collectionCfg] = axios.post.mock.calls[1];
			expect(collectionUrl).toBe('https://openapiuat.airtel.africa/merchant/v1/payments/');
			expect(collectionBody.transaction.amount).toBe(250);
			expect(collectionBody.subscriber.msisdn).toBe('712345678');
			expect(collectionBody.subscriber.country).toBe('KE');
			expect(collectionCfg.headers['X-Country']).toBe('KE');
			expect(collectionCfg.headers['X-Currency']).toBe('KES');
			expect(collectionCfg.headers.Authorization).toBe('Bearer tok_1');
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { CLIENT_ID: '', CLIENT_SECRET: '' });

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

		it('classifies a rejected collection request as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok_1' } }).mockResolvedValueOnce({
				data: { status: { code: '400', success: false, result_code: 'ESB000008', message: 'Invalid msisdn' } },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'ESB000008',
						message: 'Invalid msisdn',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a TS transaction and records the airtel_money_id', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok_1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					status: { code: '200', success: true },
					data: { transaction: { id: 'TXN-1', airtel_money_id: 'AM-1', status: 'TS' } },
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('TS');
			expect(res.data.payment_id).toBe('AM-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(axios.get).toHaveBeenCalledWith(
				'https://openapiuat.airtel.africa/standard/v1/payments/TXN-1',
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok_1' }) })
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'AM-1' });
		});

		it('classifies a TF transaction as ACQUIRER with the failure detail', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok_1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					status: { code: '200', success: true, result_code: 'DP00800001005', message: 'Insufficient balance' },
					data: { transaction: { id: 'TXN-1', airtel_money_id: 'AM-2', status: 'TF' } },
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('TF');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('DP00800001005');
			expect(res.data.failure_message).toBe('Insufficient balance');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('keeps a TIP transaction pending with no failure fields', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok_1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					status: { code: '200', success: true },
					data: { transaction: { id: 'TXN-1', status: 'TIP' } },
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('TIP');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a user decline on the USSD prompt as USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'tok_1' } });
			axios.get.mockResolvedValueOnce({
				data: {
					status: { code: '200', success: true, message: 'Transaction declined by the subscriber' },
					data: { transaction: { id: 'TXN-1', status: 'TF' } },
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});
	});

	describe('webhook', () => {
		it('maps a TS callback to success', async () => {
			const res = await client.webhook(
				reqId,
				{ transaction: { id: 'TXN-1', airtel_money_id: 'AM-1', status_code: 'TS', message: 'Success' } },
				credential
			);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('TS');
			expect(res.data.payment_id).toBe('AM-1');
		});

		it('classifies a TF callback as a failure', async () => {
			const res = await client.webhook(
				reqId,
				{ transaction: { id: 'TXN-1', status_code: 'TF', message: 'Insufficient balance' } },
				credential
			);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Insufficient balance');
		});
	});
});
