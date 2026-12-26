jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://test-app.com' }));
jest.mock('../../../types.js', () => ({ viewTypes: { RENDER: 'RENDER' } }));

const { JuspaySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

describe('JuspaySeamlessClient', () => {
	let client;
	let reqId;
	let order;
	let credential;

	beforeEach(() => {
		client = new JuspaySeamlessClient();
		reqId = 'REQ123';
		order = {
			_id: 'order1',
			trans_id: 'trans1',
			amount: '1000',
			curr_code: 'INR',
			payment_method_details: { type: 'CARD' },
			additional_info: {}, // no is_loggedin → skip customer-token path
			customer_email: 'user@example.com',
			customer_mobile: '9999999999',
			customer_first_name: 'First',
			customer_last_name: 'Last',
			acquirer_info: {
				API_KEY: 'akey',
				MERCHANT_ID: 'mid',
				ORDER_URL: 'https://api.juspay.com/',
				STATUS_URL: 'https://api.juspay.com/v1/',
			},
		};
		credential = {
			API_KEY: 'akey',
			MERCHANT_ID: 'mid',
			ORDER_URL: 'https://api.juspay.com/',
			STATUS_URL: 'https://api.juspay.com/v1/',
		};
		// Ensure all axios methods are mocked
		axios.post = jest.fn();
		axios.get = jest.fn();
		// Ensure Order.updateOne is mocked
		Order.updateOne = jest.fn().mockResolvedValue({});
		jest.clearAllMocks();

		// Ensure JuspaySeamlessClient methods are bound to the correct context
		client.createOrder = client.createOrder.bind(client);
		client.processTransaction = client.processTransaction.bind(client);
		client.statusCheck = client.statusCheck.bind(client);
		client.refund = client.refund.bind(client);
	});

	describe('createOrder', () => {
		it('handles error from _createOrderOnJuspay', async () => {
			axios.post.mockRejectedValue(new Error('Failed'));

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.success).toBe(false);
			expect(res.message).toBe("Cannot destructure property 'data' of '(intermediate value)' as it is undefined.");
		});

		it('persists failure_reason and returns flat failure fields on acquirer error', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = { data: { error_code: 'invalid.order', error_message: 'Order already created' } };
			axios.get.mockRejectedValue(err);

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('invalid.order');
			expect(res.failure_message).toBe('Order already created');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'invalid.order',
						message: 'Order already created',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies network errors without a response body as OUR_END', async () => {
			const err = new Error('socket hang up');
			axios.get.mockRejectedValue(err);

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe(null);
			expect(res.failure_message).toBe('socket hang up');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'OUR_END', step: 'CREATE_ORDER' }) }
			);
		});
	});

	describe('processTransaction', () => {
		it('returns direct redirect on successful transaction', async () => {
			const transResp = { payment: { authentication: { url: 'https://pay' } } };
			axios.post.mockResolvedValue({ data: transResp });

			const res = await client.processTransaction(order, null, credential);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.ORDER_URL}txns`,
				expect.any(String),
				expect.objectContaining({ headers: expect.any(Object) })
			);
			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.action_url).toBe('https://pay');
		});

		it('handles invalid_request_error and retries', async () => {
			const transResp = { error_code: 'invalid_request_error' };
			axios.post.mockResolvedValue({ data: transResp });

			const res = await client.processTransaction(order, { services: { banks: { methods: {} } } }, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.action_url).toBe(`/core/capture/${order._id}?retry=true`);
		});
	});

	describe('statusCheck', () => {
		it('returns status without refunds', async () => {
			const lpresponse = {
				id: 'r1',
				order_id: 'o1',
				status: 'SUCCESS',
				payment_gateway_response: { epg_txn_id: 'epg1', created: '2025-01-01' },
				refunds: [],
			};
			axios.get.mockResolvedValue({ data: lpresponse });

			const res = await client.statusCheck(order, null);

			expect(axios.get).toHaveBeenCalledWith(
				`${order.acquirer_info.STATUS_URL}orders/${order.trans_id}`,
				expect.any(Object)
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('SUCCESS');
			expect(res.payment_ref).toBe('r1');
		});

		it('handles refunds and determines REFUND_PENDING', async () => {
			const lpresponse = {
				id: 'r1',
				order_id: 'o1',
				status: 'AUTHORIZED',
				payment_gateway_response: {},
				refunds: [
					{
						status: 'PENDING',
						refund_type: '',
						refund_source: '',
						error_message: '',
						created: '2025-01-02',
						amount: 10,
						unique_request_id: 'u1',
					},
				],
			};
			axios.get.mockResolvedValue({ data: lpresponse });

			const res = await client.statusCheck(order, null);
			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('does not emit failure fields on successful status', async () => {
			const lpresponse = {
				id: 'r1',
				order_id: 'o1',
				status: 'CHARGED',
				payment_gateway_response: {},
				refunds: [],
			};
			axios.get.mockResolvedValue({ data: lpresponse });

			const res = await client.statusCheck(order, null);

			expect(res.status_code).toBe('CHARGED');
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_code).toBeUndefined();
		});

		it('emits ACQUIRER failure fields with bank error details on AUTHORIZATION_FAILED', async () => {
			const lpresponse = {
				id: 'r1',
				order_id: 'o1',
				status: 'AUTHORIZATION_FAILED',
				payment_gateway_response: { bank_error_code: '51', bank_error_message: 'Insufficient funds' },
				refunds: [],
			};
			axios.get.mockResolvedValue({ data: lpresponse });

			const res = await client.statusCheck(order, null);

			expect(res.status_code).toBe('AUTHORIZATION_FAILED');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('51');
			expect(res.failure_message).toBe('Insufficient funds');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('backfills an ISO 8583 description when the bank sends only a code', async () => {
			const lpresponse = {
				id: 'r1',
				order_id: 'o1',
				status: 'JUSPAY_DECLINED',
				payment_gateway_response: { bank_error_code: '05' },
				refunds: [],
			};
			axios.get.mockResolvedValue({ data: lpresponse });

			const res = await client.statusCheck(order, null);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('05');
			expect(res.failure_message).toContain('Do not honour');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it("maps AUTHENTICATION_FAILED to step '3DS'", async () => {
			const lpresponse = {
				id: 'r1',
				order_id: 'o1',
				status: 'AUTHENTICATION_FAILED',
				payment_gateway_response: {},
				error_code: 'AUTHENTICATION_FAILED',
				error_message: '3DS authentication failed',
				refunds: [],
			};
			axios.get.mockResolvedValue({ data: lpresponse });

			const res = await client.statusCheck(order, null);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_message).toBe('3DS authentication failed');
			expect(res.failure_step).toBe('3DS');
		});

		it('maps user-aborted payments to USER source', async () => {
			const lpresponse = {
				id: 'r1',
				order_id: 'o1',
				status: 'AUTHORIZATION_FAILED',
				payment_gateway_response: {},
				error_message: 'Payment aborted by user',
				refunds: [],
			};
			axios.get.mockResolvedValue({ data: lpresponse });

			const res = await client.statusCheck(order, null);

			expect(res.failure_source).toBe('USER');
			expect(res.failure_message).toBe('Payment aborted by user');
		});
	});

	describe('refund', () => {
		it('returns success for SUCCESS status', async () => {
			const refundResult = {
				status: 'SUCCESS',
				id: 'rf1',
				txn_id: 'tx1',
				payment_gateway_response: {},
				refunds: [],
			};
			axios.post.mockResolvedValue({ data: refundResult });

			const res = await client.refund(order, 1000);

			expect(axios.post).toHaveBeenCalledWith(
				`${order.acquirer_info.ORDER_URL}orders/${order.trans_id}/refunds`,
				expect.any(String),
				expect.objectContaining({ headers: expect.any(Object) })
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('SUCCESS');
			expect(res.payment_ref).toBe('rf1');
		});

		it('returns failure for ERROR status', async () => {
			const refundResult = { status: 'ERROR', error_message: 'ERR', refunds: [] };
			axios.post.mockResolvedValue({ data: refundResult });

			const res = await client.refund(order, 500);

			expect(res.status).toBe(false);
			expect(res.message).toBe('ERR');
		});
	});
});
