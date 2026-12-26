const crypto = require('crypto');

const { NmiSeamlessClient } = require('./index.js');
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

describe('NmiSeamlessClient', () => {
	let client;

	const credential = {
		SECURITY_KEY: 'sk_nmi_123',
		BASE_URL: 'https://secure.nmi.com',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'usd',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		desc: 'Test Pay',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new NmiSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('approved sale (response=1) -> redirects to our response handler and saves temp_order_id', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'response=1&responsetext=SUCCESS&authcode=123456&transactionid=1234567890&response_code=100',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ1', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: '1234567890' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://merchant.example.com/core/payment/response/OID_1',
			});
		});

		it('sends a form-urlencoded sale with MAJOR-unit 2dp amount and MMYY expiry', async () => {
			axios.post.mockResolvedValueOnce({ data: 'response=1&transactionid=111&response_code=100' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ2', baseOrder, {}, credential);

			const [url, rawBody, cfg] = axios.post.mock.calls[0];
			const body = new URLSearchParams(String(rawBody));
			expect(url).toBe('https://secure.nmi.com/api/transact.php');
			expect(body.get('security_key')).toBe('sk_nmi_123');
			expect(body.get('type')).toBe('sale');
			expect(body.get('amount')).toBe('123.45');
			expect(body.get('ccnumber')).toBe('4111111111111111');
			expect(body.get('ccexp')).toBe('1230');
			expect(body.get('cvv')).toBe('123');
			expect(body.get('currency')).toBe('USD');
			expect(body.get('orderid')).toBe('TXN_001');
			expect(body.get('email')).toBe('a@example.com');
			expect(body.get('first_name')).toBe('A');
			expect(body.get('last_name')).toBe('B');
			expect(cfg.headers).toEqual(expect.objectContaining({ 'Content-Type': 'application/x-www-form-urlencoded' }));
			expect(cfg.metadata).toEqual(
				expect.objectContaining({ name: AcqName.nmi, type: Type.seamless, steps: Steps.createOrder })
			);
		});

		it('redirects the customer when a 3DS/ACS redirect url is returned', async () => {
			axios.post.mockResolvedValueOnce({
				data: `response=1&transactionid=222&form_url=${encodeURIComponent('https://secure.nmi.com/3ds/abc')}`,
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://secure.nmi.com/3ds/abc');
		});

		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };

			const res = await client.createOrder('REQ4', order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('persists ACQUIRER failure_reason on a decline (response=2)', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'response=2&responsetext=DECLINE&response_code=200&transactionid=987',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toBe('DECLINE');
			// First updateOne saves temp_order_id, second persists failure_reason.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '200',
						message: 'DECLINE',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason on a gateway error (response=3)', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'response=3&responsetext=Invalid+Security+Key+REFID%3A330&response_code=300',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: '300',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a 3DS-related decline with step 3DS', async () => {
			axios.post.mockResolvedValueOnce({
				data: 'response=2&responsetext=3DS+authentication+failed&response_code=200',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ7', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: '3DS' }) }
			);
		});

		it('persists OUR_END failure_reason when the request throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ8', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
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
		const queryXml = (condition, extra = '') =>
			'<nm_response><transaction>' +
			'<transaction_id>987</transaction_id>' +
			'<order_id>TXN_001</order_id>' +
			`<condition>${condition}</condition>` +
			`<action><response_code>100</response_code><response_text>SUCCESS</response_text></action>${extra}` +
			'</transaction></nm_response>';

		it('returns success payload for a complete transaction with no failure fields', async () => {
			const order = { ...baseOrder, temp_order_id: '987' };
			axios.post.mockResolvedValueOnce({ data: queryXml('complete') });

			const res = await client.statusCheck('REQ9', order, credential);

			const [url, rawBody, cfg] = axios.post.mock.calls[0];
			const body = new URLSearchParams(String(rawBody));
			expect(url).toBe('https://secure.nmi.com/api/query.php');
			expect(body.get('security_key')).toBe('sk_nmi_123');
			expect(body.get('transaction_id')).toBe('987');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.statusCheck }));
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('complete');
			expect(res.data.payment_id).toBe('987');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('returns flat ACQUIRER failure_* fields on a failed condition', async () => {
			const order = { ...baseOrder, temp_order_id: '987' };
			axios.post.mockResolvedValueOnce({
				data:
					'<nm_response><transaction><transaction_id>987</transaction_id><order_id>TXN_001</order_id>' +
					'<condition>failed</condition>' +
					'<action><response_code>200</response_code><response_text>DECLINE</response_text></action>' +
					'</transaction></nm_response>',
			});

			const res = await client.statusCheck('REQ10', order, credential);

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

		it('returns USER failure_* fields on a canceled condition', async () => {
			const order = { ...baseOrder, temp_order_id: '987' };
			axios.post.mockResolvedValueOnce({
				data:
					'<nm_response><transaction><transaction_id>987</transaction_id>' +
					'<condition>canceled</condition></transaction></nm_response>',
			});

			const res = await client.statusCheck('REQ11', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('fails when temp_order_id is missing', async () => {
			const res = await client.statusCheck('REQ12', { ...baseOrder }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('posts a transact.php refund with converted major-unit 2dp amount', async () => {
			const order = { ...baseOrder, temp_order_id: '987' };
			convertRefundAmount.mockReturnValueOnce(55.55);
			axios.post.mockResolvedValueOnce({ data: 'response=1&transactionid=555&response_code=100' });

			const res = await client.refund('REQ13', order, credential, 55.55);

			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, AcqName.nmi, Type.seamless);
			const [url, rawBody, cfg] = axios.post.mock.calls[0];
			const body = new URLSearchParams(String(rawBody));
			expect(url).toBe('https://secure.nmi.com/api/transact.php');
			expect(body.get('type')).toBe('refund');
			expect(body.get('transactionid')).toBe('987');
			expect(body.get('amount')).toBe('55.55');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(res).toEqual({
				success: true,
				status_code: 'REFUND_INITIATED',
				refundid: '555',
				raw_response: expect.objectContaining({ response: '1', transactionid: '555' }),
			});
		});

		it('returns normalized error on a rejected refund', async () => {
			const order = { ...baseOrder, temp_order_id: '987' };
			axios.post.mockResolvedValueOnce({
				data: 'response=3&responsetext=Refund+amount+may+not+exceed+the+transaction+balance&response_code=300',
			});

			const res = await client.refund('REQ14', order, credential, 999);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund amount may not exceed the transaction balance');
			expect(res.error_code).toBe('300');
		});
	});

	describe('webhook', () => {
		const successEvent = {
			event_type: 'transaction.sale.success',
			event_body: {
				transaction_id: 't1',
				order_id: 'TXN_001',
				condition: 'complete',
				action: { response_code: '100', response_text: 'SUCCESS' },
			},
		};

		it('normalizes a success event with no failure fields', async () => {
			const res = await client.webhook({ body: successEvent }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('complete');
			expect(res.data.payment_id).toBe('t1');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.event_type).toBe('transaction.sale.success');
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

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '200',
					failure_message: 'DECLINE',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('verifies a valid HMAC signature when a signing key is configured', async () => {
			const rawBody = JSON.stringify(successEvent);
			const ts = '1700000000';
			const sig = crypto.createHmac('sha256', 'whsec_1').update(`${ts}.${rawBody}`).digest('hex');
			const webhookData = {
				body: successEvent,
				rawBody,
				headers: { 'webhook-signature': `t=${ts},s=${sig}` },
			};

			const res = await client.webhook(webhookData, { ...credential, SIGNING_KEY: 'whsec_1' });

			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('t1');
		});

		it('rejects a tampered HMAC signature', async () => {
			const webhookData = {
				body: successEvent,
				rawBody: JSON.stringify(successEvent),
				headers: { 'webhook-signature': 't=1700000000,s=deadbeef' },
			};

			const res = await client.webhook(webhookData, { ...credential, SIGNING_KEY: 'whsec_1' });

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('WEBHOOK_SIGNATURE_INVALID');
		});
	});
});
