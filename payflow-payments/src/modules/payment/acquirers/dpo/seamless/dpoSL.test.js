const { DpoSeamlessClient } = require('./index.js');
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

describe('DpoSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-DPO-SL-1';

	const credential = {
		COMPANY_TOKEN: 'CT-TOKEN-1',
		SERVICE_TYPE: '3854',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 499,
		curr_code: 'kes',
		customer_first_name: 'A',
		customer_last_name: 'B',
		desc: 'Test order',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new DpoSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder(reqId, order, {}, credential);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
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
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toBe('DPO configuration error');
		});

		it('createToken 000 + charge 000 -> saves temp_order_id and redirects to our response handler', async () => {
			axios.post
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '000', ResultExplanation: 'Transaction created', TransToken: 'TOK123' }),
				})
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '000', ResultExplanation: 'Transaction charged' }),
				});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			// Step 1 — createToken.
			const [createUrl, createBody, createCfg] = axios.post.mock.calls[0];
			expect(createUrl).toBe('https://secure.3gdirectpay.com/API/v6/');
			expect(createBody).toContain('<Request>createToken</Request>');
			expect(createBody).toContain('<PaymentAmount>499.00</PaymentAmount>');
			expect(createBody).toContain('<PaymentCurrency>KES</PaymentCurrency>');
			expect(createCfg.metadata).toEqual(
				expect.objectContaining({ reqId, name: AcqName.dpo, type: Type.seamless, steps: Steps.createOrder })
			);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'TOK123' });

			// Step 2 — chargeTokenCreditCard with the raw card.
			const [, chargeBody, chargeCfg] = axios.post.mock.calls[1];
			expect(chargeBody).toContain('<Request>chargeTokenCreditCard</Request>');
			expect(chargeBody).toContain('<TransactionToken>TOK123</TransactionToken>');
			expect(chargeBody).toContain('<CreditCardNumber>4242424242424242</CreditCardNumber>');
			expect(chargeBody).toContain('<CreditCardExpiry>1230</CreditCardExpiry>');
			expect(chargeBody).toContain('<CreditCardCVV>123</CreditCardCVV>');
			expect(chargeBody).toContain(
				`<ThreeDURL>https://merchant.example.com/core/payment/response/${baseOrder._id}</ThreeDURL>`
			);
			expect(chargeCfg.metadata).toEqual(expect.objectContaining({ steps: Steps.charge }));

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: `https://merchant.example.com/core/payment/response/${baseOrder._id}`,
			});
		});

		it('charge returns a 3DS RedirectUrl -> redirects the customer to the ACS url', async () => {
			axios.post
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '000', TransToken: 'TOK124' }),
				})
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '003', RedirectUrl: 'https://3ds.dpo.example/acs?ref=1' }),
				});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://3ds.dpo.example/acs?ref=1',
			});
			// No failure persisted on a 3DS continuation.
			expect(Order.updateOne).toHaveBeenCalledTimes(1);
		});

		it('synchronous decline -> persists ACQUIRER failure_reason with CREATE_ORDER step and renders error', async () => {
			axios.post
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '000', TransToken: 'TOK125' }),
				})
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '901', ResultExplanation: 'Insufficient funds' }),
				});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '901',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/DPO payment failed \(901\)/);
		});

		it('3DS-related decline explanation -> failure_reason step is 3DS', async () => {
			axios.post
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '000', TransToken: 'TOK126' }),
				})
				.mockResolvedValueOnce({
					data: dpoXml({ Result: '903', ResultExplanation: '3D Secure authentication failed' }),
				});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder(reqId, baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '903',
						message: '3D Secure authentication failed',
						step: '3DS',
					}),
				}
			);
		});

		it('createToken failure -> persists ACQUIRER failure_reason and renders error (no charge attempted)', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '902', ResultExplanation: 'Data mismatch in field PaymentAmount' }),
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(axios.post).toHaveBeenCalledTimes(1);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '902',
						message: 'Data mismatch in field PaymentAmount',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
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
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
		});
	});

	describe('statusCheck', () => {
		it('verifyToken Result 000 -> success with acquirer_transaction_id persisted', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK123' };
			axios.post.mockResolvedValueOnce({
				data: dpoXml({
					Result: '000',
					ResultExplanation: 'Transaction Paid',
					TransactionRef: 'DPOREF9',
					CompanyRef: 'TXN_001',
				}),
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.statusCheck(reqId, order, credential);

			const [, body, cfg] = axios.post.mock.calls[0];
			expect(body).toContain('<Request>verifyToken</Request>');
			expect(cfg.metadata).toEqual(expect.objectContaining({ type: Type.seamless, steps: Steps.statusCheck }));

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'DPOREF9' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('000');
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
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '901',
					failure_message: 'Transaction declined by issuer',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('pending (900) -> not success and no failure_* fields', async () => {
			const order = { ...baseOrder, temp_order_id: 'TOK126' };
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '900', ResultExplanation: 'Transaction not paid yet' }),
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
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

			expect(convertRefundAmount).toHaveBeenCalledWith(12000, AcqName.dpo, Type.seamless);
			const [, body, cfg] = axios.post.mock.calls[0];
			expect(body).toContain('<Request>refundToken</Request>');
			expect(body).toContain('<refundAmount>120.00</refundAmount>');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('000');
			expect(res.payment_id).toBe('TOK200');
		});

		it('non-000 refund Result -> failure with explanation as message', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '804', ResultExplanation: 'Refund not allowed' }),
			});

			const res = await client.refund(reqId, { ...baseOrder, temp_order_id: 'TOK201' }, credential, 1000);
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
				data: dpoXml({ Result: '000', TransactionRef: 'DPOREF10', CompanyRef: 'TXN_001' }),
			});

			const res = await client.webhook(reqId, { body: { TransactionToken: 'TOK300' } }, credential);

			expect(res.success).toBe(true);
			expect(res.verified).toBe(true);
			expect(res.data.status_code).toBe('000');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('classifies a verified decline as ACQUIRER / WEBHOOK', async () => {
			axios.post.mockResolvedValueOnce({
				data: dpoXml({ Result: '901', ResultExplanation: 'Transaction declined' }),
			});

			const res = await client.webhook(reqId, { body: { TransactionToken: 'TOK301' } }, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '901',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('returns unverified failure when the token is missing', async () => {
			const res = await client.webhook(reqId, { body: {} }, credential);
			expect(res.success).toBe(false);
			expect(res.verified).toBe(false);
			expect(res.message).toMatch(/Missing transaction token/i);
		});
	});
});
