const { CellulantNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amount) => amount) }));

describe('CellulantNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-CEL-NSL';
	const credential = {
		CLIENT_ID: 'cid_abc',
		CLIENT_SECRET: 'csec_xyz',
		SERVICE_CODE: 'SVC001',
		BASE_URL: 'https://api-approval.tingg.africa',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'KES',
		amount: 1500.0,
		ord_title: 'Order title',
		customer_email: 'jd@example.com',
		customer_mobile: '254700000000',
	};

	beforeEach(() => {
		client = new CellulantNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('authenticates, creates an express charge, and redirects to the Tingg hosted page', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }) // oauth token
				.mockResolvedValueOnce({
					data: {
						results: {
							checkoutRequestID: 'chk_1',
							checkoutUrl: 'https://checkout.tingg.africa/express/chk_1',
						},
					},
				}); // express charge

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://checkout.tingg.africa/express/chk_1');
			expect(res.render_data.method).toBe('GET');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'chk_1' });
			expect(axios.post).toHaveBeenCalledTimes(2);
			expect(axios.post.mock.calls[0][0]).toBe(`${credential.BASE_URL}/v1/oauth/token`);
			expect(axios.post.mock.calls[1][0]).toBe(`${credential.BASE_URL}/v1/checkout/express/charge`);
			expect(axios.post.mock.calls[1][2].headers.Authorization).toBe('Bearer BEARER-1');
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

		it('classifies a charge without a checkout URL as ACQUIRER', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } })
				.mockResolvedValueOnce({ data: { results: { statusCode: 129, statusDescription: 'Invalid service' } } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '129', step: 'CREATE_ORDER' }),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for a paid charge and records the acquirer transaction id', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }) // oauth token
				.mockResolvedValueOnce({
					data: {
						results: {
							merchantTransactionID: 'TXN-1',
							requestStatusCode: 178,
							payments: [{ CPGTransactionID: 'cpg_1' }],
						},
					},
				}); // query

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('cpg_1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'cpg_1' });
			expect(axios.post.mock.calls[1][0]).toBe(`${credential.BASE_URL}/v1/checkout/express/query`);
			expect(axios.post.mock.calls[1][1]).toEqual({
				merchantTransactionID: 'TXN-1',
				serviceCode: credential.SERVICE_CODE,
			});
		});

		it('classifies a failed charge as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'BEARER-1' } }).mockResolvedValueOnce({
				data: {
					results: {
						merchantTransactionID: 'TXN-1',
						requestStatusCode: 129,
						requestStatusDescription: 'Payment failed',
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('129');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});
	});
});
