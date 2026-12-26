const { KnetOttoNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('KnetOttoNonSeamlessClient (NSL)', () => {
	let client;
	const reqId = 'REQ-KNET-1';
	const credential = {
		URL: 'https://knetotto.example.com/',
		GATEWAY_CODE: 'GW1',
	};
	const order = {
		_id: 'OID1',
		trans_id: 'TXN001',
		amount: 12345,
		curr_code: 'kwd',
		customer_email: 'a@b.com',
		acquirer_info: {
			MID: 'MID123',
			PASSWORD: 'pass123',
			URL: 'https://gateway.example.com/',
			STATUS_URL: 'https://status.example.com/orders/',
			USERNAME: 'user1',
		},
	};

	beforeEach(() => {
		client = new KnetOttoNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ----------------- createOrder -----------------
	describe('createOrder', () => {
		it('redirects to hosted page when URL present', async () => {
			axios.post.mockResolvedValueOnce({ data: { url: 'https://pay.knetotto/redirect' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://knetotto.example.com/',
				expect.objectContaining({
					amount: 12345,
					currency_code: 'KWD',
					gateway_code: 'GW1',
					order_no: 'TXN001',
					customer_email: 'a@b.com',
					disclosure_url: expect.stringContaining('/core/acquirer_webhook/knetotto'),
					redirect_url: expect.stringContaining(`/core/payment/response/${order._id}`),
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.createOrder,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.actionUrl).toBe('https://pay.knetotto/redirect');
			expect(res.render_data.action_url).toBe('https://pay.knetotto/redirect');
		});

		it('returns error render when URL missing', async () => {
			axios.post.mockResolvedValueOnce({ data: { url: '' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Create Order Failed/i);
		});

		it('classifies URL-missing response as ACQUIRER failure and persists failure_reason', async () => {
			axios.post.mockResolvedValueOnce({ data: { url: '', error: '8103', error_text: 'Invalid gateway code' } });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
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

		it('handles axios error with no response as acquirer_down', async () => {
			const err = new Error('net down');
			err.isAxiosError = true;
			// no err.response -> acquirerDown true path
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.render_type).toBe('render');
		});

		it('classifies network exception as OUR_END and persists failure_reason', async () => {
			const err = new Error('net down');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'net down',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('classifies acquirer error body on exception as ACQUIRER failure', async () => {
			const err = new Error('Request failed with status code 400');
			err.isAxiosError = true;
			err.response = { status: 400, data: { error: 'IPAY0100263', error_text: 'Transaction denied' } };
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'IPAY0100263',
						message: 'Transaction denied',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('IPAY0100263');
			expect(res.failure_message).toBe('Transaction denied');
		});
	});

	// ----------------- statusCheck -----------------
	describe('statusCheck', () => {
		it('fails fast when acquirer_info missing', async () => {
			const res = await client.statusCheck(reqId, { ...order, acquirer_info: undefined }, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.message).toMatch(/Missing acquirer_info/i);
		});

		it('returns success data when gateway responds', async () => {
			const apiResp = {
				data: {
					result: 'success',
					order_no: 'TXN001',
					reference_number: 'REF999',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, order, credential);

			// Authorization header should be Basic base64(username:password)
			const expectedAuth =
				'Basic ' + Buffer.from(`${order.acquirer_info.USERNAME}:${order.acquirer_info.PASSWORD}`).toString('base64');

			expect(axios.post).toHaveBeenCalledWith(
				'https://status.example.com/orders/TXN001',
				{ order_no: 'TXN001' },
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expectedAuth,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'success',
					payment_ref: 'TXN001',
					payment_id: 'REF999',
					message: expect.stringMatching(/Successful Transaction/i),
					raw_response: apiResp.data,
				})
			);
			// Success results must not emit failure_* fields (generic layer clears on success).
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('spreads ACQUIRER failure fields into data on failed result with KNET error code', async () => {
			const apiResp = {
				data: {
					result: 'failed',
					order_no: 'TXN001',
					reference_number: 'REF999',
					error: '8103',
					error_text: 'Insufficient funds',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('8103');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('falls back to a generic explicit message when NOT CAPTURED has no error_text', async () => {
			const apiResp = {
				data: {
					result: 'NOT CAPTURED',
					order_no: 'TXN001',
					reference_number: 'REF999',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('NOT CAPTURED');
			expect(res.data.failure_message).toMatch(/KNet Otto payment failed/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies CANCELED result as USER failure', async () => {
			const apiResp = {
				data: {
					result: 'CANCELED',
					order_no: 'TXN001',
					reference_number: 'REF999',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toMatch(/cancelled by customer/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies DENIED BY RISK result as RISK failure', async () => {
			const apiResp = {
				data: {
					result: 'DENIED BY RISK',
					order_no: 'TXN001',
					reference_number: 'REF999',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBe('RISK');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('sets step 3DS when the failure message is authentication-related', async () => {
			const apiResp = {
				data: {
					result: 'failed',
					order_no: 'TXN001',
					reference_number: 'REF999',
					error: 'T0',
					error_text: '3DS authentication failed',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('does not emit failure fields on pending/unknown results', async () => {
			const apiResp = {
				data: {
					result: 'PENDING',
					order_no: 'TXN001',
					reference_number: 'REF999',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('returns error render when response data missing', async () => {
			axios.post.mockResolvedValueOnce({ data: null });

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Invalid response/i);
		});

		it('handles axios error path and sets acquirer_down when no response', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Status Check Failed/i);
		});
	});

	// ----------------- refund -----------------
	describe('refund', () => {
		it('returns success with refund details', async () => {
			const apiResp = {
				data: {
					result: 'SUCCESS',
					order: { id: 'O1' },
					transaction: { receipt: 'RCPT-1' },
				},
			};
			axios.put.mockResolvedValueOnce(apiResp);

			const res = await client.refund(reqId, order, credential, 5000); // amount in smallest unit

			// Authorization: Basic merchant.MID:PASSWORD
			const expectedAuth =
				'Basic ' +
				Buffer.from(`merchant.${order.acquirer_info.MID}:${order.acquirer_info.PASSWORD}`).toString('base64');

			expect(axios.put).toHaveBeenCalledWith(
				expect.stringMatching(
					/^https:\/\/gateway\.example\.com\/api\/rest\/version\/66\/merchant\/MID123\/order\/TXN001\/transaction\/TXN001\d{4}$/
				),
				expect.objectContaining({
					apiOperation: 'REFUND',
					transaction: expect.objectContaining({
						amount: expect.any(Number), // refundAmount/100 after convertRefundAmount
						currency: 'KWD',
					}),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expectedAuth,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.refundOrder,
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('SUCCESS');
			expect(res.refundid).toBe('RCPT-1');
			expect(res.payment_ref).toBe('RCPT-1');
			expect(res.payment_id).toBe('TXN001');
			expect(res.raw_response).toEqual(apiResp.data);
		});

		it('returns failure when "order" missing in response', async () => {
			axios.put.mockResolvedValueOnce({ data: { result: 'FAIL', transaction: {} } });

			const res = await client.refund(reqId, order, credential, 2500);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(false);
			expect(res.message).toEqual({ result: 'FAIL', transaction: {} });
		});

		it('handles axios error, sets error_code and acquirer_down appropriately', async () => {
			const err = new Error('bad');
			err.isAxiosError = true;
			err.response = { status: 400, data: { message: 'Invalid' } };
			axios.put.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, order, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.error_code).toBe(400);
			expect(res.message).toBe('Invalid');
			expect(res.raw_response).toEqual({ message: 'Invalid' });
			expect(res.acquirer_down).toBe(false);
		});
	});

	// ----------------- webhook -----------------
	describe('webhook', () => {
		it('updates order as CAPTURED when result is success', async () => {
			const hook = { result: 'success', order_no: 'TXN001', reference_number: 'R1', amount: 321 };
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'CAPTURED' });

			const res = await client.webhook(hook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN001' },
				{
					$set: {
						status: 'CAPTURED',
						acquirer_transaction_id: 'R1',
					},
				},
				{ new: true, lean: true }
			);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN001');
			expect(res.pay_id).toBe('R1');
		});

		it('sets FAIL when result is failed', async () => {
			const hook = { result: 'failed', order_no: 'TXN001', reference_number: 'R2' };
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'FAIL' });

			const res = await client.webhook(hook);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
		});

		it('persists failure_reason on failed webhook with KNET error details', async () => {
			const hook = {
				result: 'failed',
				order_no: 'TXN001',
				reference_number: 'R2',
				error: '8103',
				error_text: 'Insufficient funds',
			};
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'FAIL' });

			await client.webhook(hook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN001' },
				{
					$set: expect.objectContaining({
						status: 'FAIL',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: '8103',
							message: 'Insufficient funds',
							step: 'WEBHOOK',
						}),
					}),
				},
				{ new: true, lean: true }
			);
		});

		it('does not add failure_reason to $set on successful webhook', async () => {
			const hook = { result: 'success', order_no: 'TXN001', reference_number: 'R1' };
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'CAPTURED' });

			await client.webhook(hook);

			const setArg = Order.findOneAndUpdate.mock.calls[0][1].$set;
			expect(setArg.failure_reason).toBeUndefined();
		});

		it('sets PENDING when result is other', async () => {
			const hook = { result: 'anything', order_no: 'TXN001', reference_number: 'R3' };
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'PENDING' });

			const res = await client.webhook(hook);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('PENDING');
		});

		it('returns status false when order not found', async () => {
			const hook = { result: 'success', order_no: 'UNKNOWN', reference_number: 'R4' };
			Order.findOneAndUpdate.mockResolvedValueOnce(null);

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Order not found/i);
			expect(res.status_code).toBe('CAPTURED'); // computed from result=success even if order missing
		});

		it('handles DB error gracefully', async () => {
			const hook = { result: 'success', order_no: 'TXN001', reference_number: 'R5' };
			Order.findOneAndUpdate.mockRejectedValueOnce(new Error('DB fail'));

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Error processing KNet Otto webhook/i);
			expect(res.error).toBe('DB fail');
		});
	});
});
