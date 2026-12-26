const { DpoNonSeamlessClient } = require('./index.js');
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

/** Builds a DPO API3G XML response string from tag/value pairs. */
function dpoXml(fields) {
	const body = Object.entries(fields)
		.map(([tag, value]) => `<${tag}>${value}</${tag}>`)
		.join('');
	return `<?xml version="1.0" encoding="utf-8"?><API3G>${body}</API3G>`;
}

describe('DpoNonSeamlessClient (NSL)', () => {
	let client;
	const reqId = 'REQ-DPO-NSL-1';

	const credential = {
		COMPANY_TOKEN: 'CT-TOKEN-1',
		SERVICE_TYPE: '3854',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 499,
		curr_code: 'kes',
		desc: 'Test order',
	};

	beforeEach(() => {
		client = new DpoNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('Result 000 -> saves temp_order_id and redirects to payv2.php', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '000', ResultExplanation: 'Transaction created', TransToken: 'TOK123' }),
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://secure.3gdirectpay.com/API/v6/');
			expect(body).toContain('<Request>createToken</Request>');
			expect(body).toContain('<CompanyToken>CT-TOKEN-1</CompanyToken>');
			expect(body).toContain('<PaymentAmount>499.00</PaymentAmount>');
			expect(body).toContain('<PaymentCurrency>KES</PaymentCurrency>');
			expect(body).toContain(`<CompanyRef>${baseOrder.trans_id}</CompanyRef>`);
			expect(body).toContain(
				`<RedirectURL>https://merchant.example.com/core/payment/response/${baseOrder._id}</RedirectURL>`
			);
			expect(body).toContain('<ServiceType>3854</ServiceType>');
			expect(cfg.headers).toEqual(expect.objectContaining({ 'Content-Type': 'application/xml' }));
			expect(cfg.metadata).toEqual(
				expect.objectContaining({ reqId, name: AcqName.dpo, type: Type.nonseamless, steps: Steps.createOrder })
			);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'TOK123' });

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data).toEqual(
				expect.objectContaining({
					type: 'REDIRECT',
					action_url: 'https://secure.3gdirectpay.com/payv2.php?ID=TOK123',
					method: 'GET',
					form_fields: { ID: 'TOK123' },
				})
			);
			expect(res.acquirer_type).toBe(`${AcqName.dpo}_${Type.nonseamless}`);
		});

		it('missing credentials -> persists OUR_END failure_reason and renders configuration error', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, { COMPANY_TOKEN: 'CT-TOKEN-1' });

			expect(axios.post).not.toHaveBeenCalled();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						message: 'Missing required DPO credentials',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.errormsg).toBe('DPO configuration error');
		});

		it('non-000 Result -> persists ACQUIRER failure_reason and returns failure fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '901', ResultExplanation: 'Transaction declined' }),
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '901',
						message: 'Transaction declined',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('901');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('unparseable response -> persists OUR_END INVALID_XML_RESPONSE', async () => {
			axios.post.mockResolvedValueOnce({ data: '<html>gateway error</html>' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'INVALID_XML_RESPONSE',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
		});

		it('network exception -> persists OUR_END CREATE_ORDER_EXCEPTION', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'network down',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
		});
	});

	describe('statusCheck', () => {
		it('verifyToken Result 000 -> success with acquirer_transaction_id persisted', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK123' };
			axios.post.mockResolvedValueOnce({
				data: dpoXml({
					Result: '000',
					ResultExplanation: 'Transaction Paid',
					TransactionApproval: 'APPR1',
					TransactionRef: 'DPOREF9',
					CompanyRef: 'TXN_001',
				}),
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.statusCheck(reqId, order, credential);

			const [, body, cfg] = axios.post.mock.calls[0];
			expect(body).toContain('<Request>verifyToken</Request>');
			expect(body).toContain('<TransactionToken>TOK123</TransactionToken>');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.statusCheck }));

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'DPOREF9' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('000');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.payment_id).toBe('DPOREF9');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('declined verifyToken -> failure fields classified as ACQUIRER / AUTHORIZATION', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK124' };
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '901', ResultExplanation: 'Transaction declined by issuer' }),
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('901');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '901',
					failure_message: 'Transaction declined by issuer',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('cancelled (904) -> USER failure source', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK125' };
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '904', ResultExplanation: 'Cancelled by customer' }),
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('904');
		});

		it('pending (900) -> not success and no failure_* fields', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK126' };
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '900', ResultExplanation: 'Transaction not paid yet' }),
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('900');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('missing transaction token -> OUR_END NO_RESPONSE_DATA failure', async () => {
			const res = await client.statusCheck(reqId, { ...baseOrder }, credential);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'OUR_END',
					failure_code: 'NO_RESPONSE_DATA',
					failure_step: 'PAYMENT_RESPONSE',
				})
			);
		});
	});

	describe('refund', () => {
		it('refundToken Result 000 -> success with converted amount in the XML', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK200' };
			convertRefundAmount.mockReturnValueOnce('120.00');
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '000', ResultExplanation: 'Refund processed' }),
			});

			const res = await client.refund(reqId, order, credential, 12000);

			expect(convertRefundAmount).toHaveBeenCalledWith(12000, AcqName.dpo, Type.nonseamless);
			const [, body, cfg] = axios.post.mock.calls[0];
			expect(body).toContain('<Request>refundToken</Request>');
			expect(body).toContain('<TransactionToken>TOK200</TransactionToken>');
			expect(body).toContain('<refundAmount>120.00</refundAmount>');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('000');
			expect(res.payment_id).toBe('TOK200');
		});

		it('non-000 refund Result -> failure with explanation as message', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK201' };
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '804', ResultExplanation: 'Refund not allowed' }),
			});

			const res = await client.refund(reqId, order, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund not allowed');
		});

		it('handles axios error', async () => {
			axios.post.mockRejectedValueOnce(new Error('refund API down'));
			const res = await client.refund(reqId, { ...baseOrder, temp_order_id: 'TOK202' }, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/refund API down/);
		});
	});

	describe('webhook', () => {
		it('re-verifies the pushed token and returns success on verified 000', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({
					Result: '000',
					ResultExplanation: 'Transaction Paid',
					TransactionRef: 'DPOREF10',
					CompanyRef: 'TXN_001',
				}),
			});

			const res = await client.webhook(reqId, { body: { TransactionToken: 'TOK300' } }, credential);

			const [, body] = axios.post.mock.calls[0];
			expect(body).toContain('<Request>verifyToken</Request>');
			expect(body).toContain('<TransactionToken>TOK300</TransactionToken>');
			expect(res.success).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.data.status_code).toBe('000');
			expect(res.data.payment_id).toBe('DPOREF10');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a verified decline as ACQUIRER / WEBHOOK', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '901', ResultExplanation: 'Transaction declined' }),
			});

			const res = await client.webhook(reqId, { body: { TransactionToken: 'TOK301' } }, credential);

			expect(res.success).toBe(false);
			expect(res.verified).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '901',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('extracts the token from a raw XML push body', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '000', TransactionRef: 'DPOREF11' }),
			});

			const res = await client.webhook(reqId, { body: dpoXml({ TransactionToken: 'TOK302' }) }, credential);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('DPOREF11');
		});

		it('returns unverified failure when the token is missing', async () => {
			const res = await client.webhook(reqId, { body: {} }, credential);
			expect(res.success).toBe(false);
			expect(res.verified).toBe(false);
			expect(res.message).toMatch(/Missing transaction token/i);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});
});
