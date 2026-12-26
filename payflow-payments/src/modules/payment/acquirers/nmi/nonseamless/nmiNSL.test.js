const { NmiNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');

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
	convertRefundAmount: jest.fn((amt) => amt),
}));

describe('NmiNonSeamlessClient', () => {
	let client;

	const credential = {
		API_KEY: 'nmi_api_key_1',
		SECURITY_KEY: 'sk_nmi_123',
		BASE_URL: 'https://secure.nmi.com',
	};

	const order = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 499.0,
		curr_code: 'usd',
		desc: 'Test Pay',
		ord_title: 'Order title',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new NmiNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the three-step form-url and saves the token as temp_order_id', async () => {
			axios.post.mockResolvedValueOnce({
				data:
					'<three-step-response><result>1</result><result-text>OK</result-text>' +
					'<form-url>https://secure.nmi.com/api/v2/three-step/abc123token</form-url></three-step-response>',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ1', order, {}, credential);

			const [url, xmlBody, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://secure.nmi.com/api/v2/three-step');
			expect(xmlBody).toContain('<api-key>nmi_api_key_1</api-key>');
			expect(xmlBody).toContain(
				'<redirect-url>https://merchant.example.com/core/payment/response/OID_1</redirect-url>'
			);
			expect(xmlBody).toContain('<amount>499.00</amount>');
			expect(xmlBody).toContain('<currency>USD</currency>');
			expect(xmlBody).toContain('<order-id>TXN_001</order-id>');
			expect(cfg.headers).toEqual(expect.objectContaining({ 'Content-Type': 'text/xml' }));
			expect(cfg.metadata).toEqual(
				expect.objectContaining({ name: AcqName.nmi, type: Type.nonseamless, steps: Steps.createOrder })
			);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://secure.nmi.com/api/v2/three-step/abc123token');
			expect(res.acquirer_type).toBe(`${AcqName.nmi}_${Type.nonseamless}`);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'abc123token' });
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder('REQ2', order, {}, {});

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
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a three-step rejection as ACQUIRER when no form-url is returned', async () => {
			axios.post.mockResolvedValueOnce({
				data:
					'<three-step-response><result>3</result><result-code>300</result-code>' +
					'<result-text>Invalid amount</result-text></three-step-response>',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', order, {}, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '300',
						message: 'Invalid amount',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when the request throws without a response', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', order, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('completes step 3 with the callback token-id and records the transaction id', async () => {
			const ord = { ...order, callbackdata: { 'token-id': 'tok_1' } };
			axios.post.mockResolvedValueOnce({
				data:
					'<complete-action-response><result>1</result><result-text>SUCCESS</result-text>' +
					'<result-code>100</result-code><transaction-id>987654</transaction-id></complete-action-response>',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.statusCheck('REQ5', ord, credential);

			const [url, xmlBody] = axios.post.mock.calls[0];
			expect(url).toBe('https://secure.nmi.com/api/v2/three-step');
			expect(xmlBody).toContain('<token-id>tok_1</token-id>');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('complete');
			expect(res.data.payment_id).toBe('987654');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: ord._id },
				{ acquirer_transaction_id: '987654', temp_order_id: '987654' }
			);
		});

		it('returns flat ACQUIRER failure_* fields on a declined step-3 completion', async () => {
			const ord = { ...order, callbackdata: { 'token-id': 'tok_2' } };
			axios.post.mockResolvedValueOnce({
				data:
					'<complete-action-response><result>2</result><result-code>200</result-code>' +
					'<result-text>Transaction was declined by processor</result-text>' +
					'<transaction-id>987655</transaction-id></complete-action-response>',
			});

			const res = await client.statusCheck('REQ6', ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '200',
					failure_message: 'Transaction was declined by processor',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('falls back to query.php and classifies a failed condition', async () => {
			const ord = { ...order, callbackdata: {}, acquirer_transaction_id: '987' };
			axios.post.mockResolvedValueOnce({
				data:
					'<nm_response><transaction><transaction_id>987</transaction_id><order_id>TXN_001</order_id>' +
					'<condition>failed</condition>' +
					'<action><response_code>200</response_code><response_text>DECLINE</response_text></action>' +
					'</transaction></nm_response>',
			});

			const res = await client.statusCheck('REQ7', ord, credential);

			const [url, rawBody] = axios.post.mock.calls[0];
			const body = new URLSearchParams(String(rawBody));
			expect(url).toBe('https://secure.nmi.com/api/query.php');
			expect(body.get('security_key')).toBe('sk_nmi_123');
			expect(body.get('transaction_id')).toBe('987');
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('failed');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '200',
					failure_message: 'DECLINE',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns OUR_END failure when no token or transaction reference is present', async () => {
			const res = await client.statusCheck('REQ8', { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a transact.php refund with converted major-unit 2dp amount', async () => {
			const ord = { ...order, acquirer_transaction_id: '987' };
			convertRefundAmount.mockReturnValueOnce(120.5);
			axios.post.mockResolvedValueOnce({ data: 'response=1&transactionid=555&response_code=100' });

			const res = await client.refund('REQ9', ord, credential, 120.5);

			expect(convertRefundAmount).toHaveBeenCalledWith(120.5, AcqName.nmi, Type.nonseamless);
			const [url, rawBody, cfg] = axios.post.mock.calls[0];
			const body = new URLSearchParams(String(rawBody));
			expect(url).toBe('https://secure.nmi.com/api/transact.php');
			expect(body.get('type')).toBe('refund');
			expect(body.get('transactionid')).toBe('987');
			expect(body.get('amount')).toBe('120.50');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res.success).toBe(true);
			expect(res.refundid).toBe('555');
		});

		it('fails without a transaction reference', async () => {
			const res = await client.refund('REQ10', { ...order }, credential, 10);

			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NOT_POSSIBLE');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('normalizes a success event with no failure fields', async () => {
			const event = {
				event_type: 'transaction.sale.success',
				event_body: {
					transaction_id: 't1',
					order_id: 'TXN_001',
					condition: 'complete',
					action: { response_code: '100', response_text: 'SUCCESS' },
				},
			};

			const res = await client.webhook({ body: event }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('complete');
			expect(res.data.payment_id).toBe('t1');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on a sale failure event', async () => {
			const event = {
				event_type: 'transaction.sale.failure',
				event_body: {
					transaction_id: 't2',
					order_id: 'TXN_001',
					condition: 'failed',
					action: { response_code: '200', response_text: 'DECLINE' },
				},
			};

			const res = await client.webhook({ body: event }, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '200',
					failure_message: 'DECLINE',
					failure_step: 'WEBHOOK',
				})
			);
		});
	});
});
