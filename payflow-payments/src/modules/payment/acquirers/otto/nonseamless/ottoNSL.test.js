const axios = require('axios');

const { OttoNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const { viewTypes } = require('../../../types.js'); // <-- use your constants
const { AcqName, Type, Steps } = require('../../acqNames.js');

jest.mock('axios');
jest.mock('../../../../../database/models/order.js');

describe('OttoNonSeamlessClient (NSL)', () => {
	const originalAppUrl = process.env.APP_URL;
	beforeAll(() => {
		process.env.APP_URL = 'https://checkout.example';
	});
	afterAll(() => {
		if (originalAppUrl === undefined) delete process.env.APP_URL;
		else process.env.APP_URL = originalAppUrl;
	});
	let client;
	const reqId = 'REQ-OTTO-1';

	const credential = {
		URL: 'https://api.otto-pay.example/',
		AUTHORIZATION: 'OTTO_API_KEY',
		GATEWAY_CODE: 'GW123',
		MID: 'MID001',
		PASSWORD: 's3cr3t',
	};

	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TX-1001',
		amount: 12345,
		curr_code: 'usd',
		customer_email: 'john@doe.com',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_mobile: '9999999999',
	};

	beforeEach(() => {
		client = new OttoNonSeamlessClient();
		jest.clearAllMocks();
	});

	// -----------------------
	// createOrder
	// -----------------------
	describe('createOrder', () => {
		it('returns REDIRECT with session_id on success', async () => {
			const checkout_url = 'https://checkout.otto.example/pay?session_id=SESS_12345&foo=bar';

			axios.post.mockResolvedValueOnce({
				data: { state: 'created', checkout_url },
			});

			Order.updateOne.mockResolvedValue({ acknowledged: true, modifiedCount: 1 });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			// Verify POST called with critical fields
			expect(axios.post).toHaveBeenCalledWith(
				credential.URL,
				expect.objectContaining({
					amount: Number(baseOrder.amount),
					type: 'e_commerce',
					currency_code: baseOrder.curr_code.toUpperCase(),
					pg_codes: [credential.GATEWAY_CODE],
					customer_email: baseOrder.customer_email,
					full_name: `${baseOrder.customer_first_name} ${baseOrder.customer_last_name}`,
					policy_no: baseOrder.trans_id,
					customer_phone: baseOrder.customer_mobile,
					redirect_url: `https://checkout.example/core/payment/response/${baseOrder._id}`,
					webhook_url: 'https://checkout.example/core/acquirer_webhook/otto',
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: `Api-Key ${credential.AUTHORIZATION}`,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.createOrder,
						name: AcqName.otto,
						type: Type.nonseamless,
					}),
				})
			);

			// Ensure session_id persisted
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'SESS_12345' });

			// Response contract (use constants instead of raw strings)
			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data).toEqual(
				expect.objectContaining({
					type: 'REDIRECT',
					action_url: checkout_url,
					method: 'GET',
					form_fields: { session_id: 'SESS_12345' },
				})
			);
			expect(res.acquirer_type).toBe(`${AcqName.otto}_${Type.nonseamless}`);
		});

		it('returns error render when API returns non-created state', async () => {
			axios.post.mockResolvedValueOnce({ data: { state: 'error' } });

			const res = await client.createOrder(reqId, baseOrder, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.errormsg).toMatch(/Otto order creation failed/);
		});

		it('returns error render on thrown error', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));
			const res = await client.createOrder(reqId, baseOrder, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.errormsg).toMatch(/network down|creation error/i);
		});

		it('classifies non-created response as ACQUIRER failure and persists failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: { state: 'error', error: '8103', error_text: 'Invalid gateway code' },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true, modifiedCount: 1 });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '8103',
						message: 'Invalid gateway code',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('8103');
			expect(res.failure_message).toBe('Invalid gateway code');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('classifies network exception as OUR_END and persists failure_reason', async () => {
			axios.post.mockRejectedValueOnce(new Error('network down'));
			Order.updateOne.mockResolvedValue({ acknowledged: true, modifiedCount: 1 });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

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
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('classifies acquirer error body on exception as ACQUIRER failure', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = { status: 400, data: { error: 'IPAY0100263', error_text: 'Transaction denied' } };
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({ acknowledged: true, modifiedCount: 1 });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'IPAY0100263',
						message: 'Transaction denied',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('IPAY0100263');
			expect(res.failure_message).toBe('Transaction denied');
		});

		it('does not fail createOrder result when the failure_reason DB write throws', async () => {
			axios.post.mockResolvedValueOnce({ data: { state: 'error' } });
			Order.updateOne.mockRejectedValueOnce(new Error('DB down'));

			const res = await client.createOrder(reqId, baseOrder, null, credential);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});
	});

	// -----------------------
	// statusCheck
	// -----------------------
	describe('statusCheck', () => {
		it('maps CAPTURED -> success', async () => {
			const order = { ...baseOrder, status: 'CAPTURED', acquirer_transaction_id: 'PG-1' };
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data).toEqual({
				status_code: 'success',
				payment_ref: order._id,
				payment_id: 'PG-1',
			});
		});

		it('maps FAIL -> failed', async () => {
			const order = { ...baseOrder, status: 'FAIL', acquirer_transaction_id: 'PG-2' };
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('failed');
		});

		it('spreads generic ACQUIRER failure fields into data on FAIL without stored failure_reason', async () => {
			const order = { ...baseOrder, status: 'FAIL', acquirer_transaction_id: 'PG-2' };
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBeNull();
			expect(res.data.failure_message).toBe('Otto payment failed');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('re-emits the stored (webhook-classified) failure_reason fields on FAIL', async () => {
			const order = {
				...baseOrder,
				status: 'FAIL',
				acquirer_transaction_id: 'PG-2',
				failure_reason: {
					source: 'USER',
					code: 'canceled',
					message: 'Payment cancelled by customer on Otto page',
					action: null,
					step: 'WEBHOOK',
				},
			};
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('canceled');
			expect(res.data.failure_message).toBe('Payment cancelled by customer on Otto page');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('does not emit failure_* fields on success or pending', async () => {
			const okOrder = { ...baseOrder, status: 'CAPTURED', acquirer_transaction_id: 'PG-1' };
			const resOk = await client.statusCheck(reqId, okOrder, credential);
			expect(resOk.data.failure_source).toBeUndefined();

			const pendOrder = { ...baseOrder, status: 'PENDING', acquirer_transaction_id: 'PG-3' };
			const resPend = await client.statusCheck(reqId, pendOrder, credential);
			expect(resPend.data.failure_source).toBeUndefined();
		});

		it('maps other -> pending', async () => {
			const order = { ...baseOrder, status: 'PENDING', acquirer_transaction_id: 'PG-3' };
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('pending');
		});

		it('handles thrown error', async () => {
			const res = await client.statusCheck(reqId, undefined, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBeDefined();
		});
	});

	// -----------------------
	// refund
	// -----------------------
	describe('refund', () => {
		it('returns normalized success payload when gateway returns order object', async () => {
			const refundAmount = 5050; // smallest unit
			const responseData = {
				order: { id: 'ORD-1' },
				result: 'SUCCESS',
				transaction: { receipt: 'RCPT-99' },
			};
			axios.put.mockResolvedValueOnce({ data: responseData });

			const res = await client.refund(reqId, baseOrder, credential, refundAmount);

			// Ensure axios.put endpoint has 4 random digits appended
			expect(axios.put).toHaveBeenCalledWith(
				expect.stringMatching(
					new RegExp(
						`^${credential.URL}api/rest/version/66/merchant/${credential.MID}/order/${baseOrder.trans_id}/transaction/${baseOrder.trans_id}\\d{4}$`
					)
				),
				{
					apiOperation: 'REFUND',
					transaction: {
						amount: refundAmount / 100,
						currency: baseOrder.curr_code.toUpperCase(),
					},
				},
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringMatching(/^Basic /),
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.refundOrder,
						name: AcqName.otto,
						type: Type.nonseamless,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('SUCCESS');
			expect(res.payment_ref).toBe('RCPT-99');
			expect(res.payment_id).toBe(baseOrder.trans_id);
			expect(res.raw_response).toEqual(responseData);
		});

		it('returns failure when gateway response has no order object', async () => {
			axios.put.mockResolvedValueOnce({ data: { result: 'DECLINED' } });
			const res = await client.refund(reqId, baseOrder, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toEqual({ result: 'DECLINED' });
		});

		it('handles axios error', async () => {
			axios.put.mockRejectedValueOnce(new Error('refund API down'));
			const res = await client.refund(reqId, baseOrder, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/refund API down/);
		});
	});

	// -----------------------
	// webhook
	// -----------------------
	describe('webhook', () => {
		const hookBase = {
			result: 'success',
			session_id: 'SESS_123',
			reference_number: 'PG-REF-1',
		};

		it('updates order and returns CAPTURED on success', async () => {
			const updated = { _id: 'OID-1', trans_id: 'TX-1001' };
			Order.findOneAndUpdate.mockResolvedValueOnce(updated);

			const res = await client.webhook(hookBase);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: 'SESS_123' },
				{
					status: 'CAPTURED',
					acquirer_transaction_id: 'PG-REF-1',
				},
				{ new: true }
			);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe(updated.trans_id);
			expect(res.pay_id).toBe('PG-REF-1');
			expect(res.acqName).toBe(`${AcqName.otto}_${Type.nonseamless}`);
		});

		it('maps failed -> FAIL and anything-else -> PENDING', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TX-1001' });
			const resFail = await client.webhook({ ...hookBase, result: 'failed' });
			expect(resFail.status_code).toBe('FAIL');

			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TX-1001' });
			const resPend = await client.webhook({ ...hookBase, result: 'random' });
			expect(resPend.status_code).toBe('PENDING');
		});

		it('writes classified failure_reason on failed webhook (ACQUIRER, step WEBHOOK)', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TX-1001' });

			await client.webhook({ ...hookBase, result: 'failed', error: '8103', error_text: 'Insufficient funds' });

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: hookBase.session_id },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '8103',
						message: 'Insufficient funds',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true }
			);
		});

		it('sets step 3DS when the failed webhook message is authentication-related', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TX-1001' });

			await client.webhook({ ...hookBase, result: 'failed', error_text: '3D Secure authentication failed' });

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ temp_order_id: hookBase.session_id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						message: '3D Secure authentication failed',
						step: '3DS',
					}),
				}),
				{ new: true }
			);
		});

		it('does not write failure_reason on success or pending webhooks', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TX-1001' });
			await client.webhook(hookBase);
			expect(Order.findOneAndUpdate).toHaveBeenLastCalledWith(
				{ temp_order_id: hookBase.session_id },
				expect.not.objectContaining({ failure_reason: expect.anything() }),
				{ new: true }
			);

			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TX-1001' });
			await client.webhook({ ...hookBase, result: 'random' });
			expect(Order.findOneAndUpdate).toHaveBeenLastCalledWith(
				{ temp_order_id: hookBase.session_id },
				expect.not.objectContaining({ failure_reason: expect.anything() }),
				{ new: true }
			);
		});

		it('returns status:false when session_id missing', async () => {
			const res = await client.webhook({ result: 'success' });
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Missing session_id/i);
		});

		it('handles DB error', async () => {
			Order.findOneAndUpdate.mockRejectedValueOnce(new Error('DB fail'));
			const res = await client.webhook(hookBase);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/DB fail/);
			expect(res.raw_response).toEqual(hookBase);
		});
	});

	// -----------------------
	// processTransaction
	// -----------------------
	describe('processTransaction', () => {
		it('delegates to createOrder', async () => {
			const spy = jest
				.spyOn(client, 'createOrder')
				.mockResolvedValue({ success: true, render_type: viewTypes.REDIRECT });

			const out = await client.processTransaction(baseOrder, null, credential);
			expect(spy).toHaveBeenCalledWith('', baseOrder, null, credential);
			expect(out).toEqual({ success: true, render_type: viewTypes.REDIRECT });
		});
	});
});
