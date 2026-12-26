const { MastercardNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

describe('MastercardNonSeamlessClient (NSL)', () => {
	let client;
	const reqId = 'REQ-MC-1';
	const credential = {
		MID: 'MERCHANT123',
		PASSWORD: 'secret',
		ORDER_URL: 'https://mastercard.example.com/checkout',
		url: 'https://widget.mastercard.example.com/session',
	};

	const order = {
		_id: 'OID1',
		trans_id: 'TXN001',
		amount: 12345, // smallest unit; createOrder toFixed(2) applied to Number(amount)
		curr_code: 'kwd',
	};

	beforeEach(() => {
		client = new MastercardNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ----------------- createOrder -----------------
	describe('createOrder', () => {
		it('parses gateway form data and returns RENDER with form_fields', async () => {
			// Simulate Mastercard returning urlencoded "++" joined records
			const mcResp = {
				data: 'session.id=sid123&foo=bar++' + 'session.id=sid456&baz=qux', // parseOrder takes [0], then maps session.id -> sessionid
			};
			axios.post.mockResolvedValueOnce(mcResp);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://mastercard.example.com/checkout',
				expect.stringContaining('apiOperation=INITIATE_CHECKOUT'),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.createOrder,
					}),
				})
			);

			// body assertions (encoded)
			const sentBody = axios.post.mock.calls[0][1];
			expect(sentBody).toContain('apiUsername=merchant.MERCHANT123');
			expect(sentBody).toContain('merchant=MERCHANT123');
			expect(sentBody).toContain(`order.id=${order.trans_id}`);
			expect(sentBody).toContain('order.currency=KWD');
			// amount turns into 12345 -> "12345.00" (Number -> toFixed(2))
			expect(sentBody).toContain('order.amount=12345.00');
			expect(sentBody).toContain(encodeURIComponent(`/core/payment/response/${order._id}`));

			// response
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('process_seamless_form_mastercard');
			expect(res.render_data.action_url).toBe(credential.url);
			expect(res.render_data.method).toBe('POST');
			expect(res.render_data.form_fields).toEqual(
				expect.objectContaining({
					'session.id': 'sid123',
					sessionid: 'sid123',
					name: credential.NAME, // may be undefined; code sets result.name = credential.NAME
				})
			);
		});

		it('returns error render on axios failure', async () => {
			const err = new Error('down');
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('down');
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Create Order Failed/i);
		});

		it('classifies a plain exception as OUR_END and persists failure_reason', async () => {
			axios.post.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('socket hang up');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'socket hang up',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies an MPGS error body as ACQUIRER using error.cause/error.explanation', async () => {
			const err = new Error('Request failed with status code 400');
			err.response = {
				status: 400,
				data: { error: { cause: 'INVALID_REQUEST', explanation: 'Value order.id is already in use' } },
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('INVALID_REQUEST');
			expect(res.failure_message).toBe('Value order.id is already in use');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INVALID_REQUEST',
						message: 'Value order.id is already in use',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	// ----------------- statusCheck -----------------
	describe('statusCheck', () => {
		const acqOrder = {
			...order,
			acquirer_info: {
				MID: 'MERCHANT123',
				PASSWORD: 'secret',
				STATUS_URL: 'https://status.mastercard.example.com',
			},
		};

		it('returns success with mapped fields when transaction array is present', async () => {
			const apiResp = {
				data: {
					transaction: [
						{
							result: 'SUCCESS',
							transaction: { receipt: 'RCP-1' },
							response: { acquirerMessage: 'Approved' },
						},
					],
				},
			};
			axios.get.mockResolvedValueOnce(apiResp);

			const res = await client.statusCheck(reqId, acqOrder, credential);

			const expectedUrl = 'https://status.mastercard.example.com/merchant/MERCHANT123/order/TXN001';
			const expectedAuth = 'Basic ' + Buffer.from('merchant.MERCHANT123:secret').toString('base64');

			expect(axios.get).toHaveBeenCalledWith(
				expectedUrl,
				expect.objectContaining({
					headers: { Authorization: expectedAuth },
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res).toEqual({
				success: true,
				status_code: 'SUCCESS',
				payment_ref: 'RCP-1',
				payment_id: 'TXN001',
				raw_response: apiResp.data,
				message: 'Approved',
			});
		});

		it('emits failure_* fields on a FAILURE result with gatewayCode and acquirer message', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					transaction: [
						{
							result: 'FAILURE',
							transaction: { receipt: 'RCP-2' },
							response: { gatewayCode: 'DECLINED', acquirerCode: '05', acquirerMessage: 'DECLINED BY BANK' },
						},
					],
				},
			});

			const res = await client.statusCheck(reqId, acqOrder, credential);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('FAILURE');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('DECLINED');
			expect(res.failure_message).toBe('DECLINED BY BANK');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('backfills the message from the ISO 8583 acquirerCode when MPGS sends no text', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					transaction: [
						{
							result: 'FAILURE',
							transaction: { receipt: 'RCP-3' },
							response: { gatewayCode: 'DECLINED', acquirerCode: '51' },
						},
					],
				},
			});

			const res = await client.statusCheck(reqId, acqOrder, credential);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('DECLINED');
			expect(res.failure_message).toMatch(/Insufficient funds/i);
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('maps a cancelled payment to USER and an authentication failure to step 3DS', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					transaction: [
						{
							result: 'FAILURE',
							transaction: { receipt: 'RCP-4' },
							response: { gatewayCode: 'CANCELLED' },
						},
					],
				},
			});

			const cancelled = await client.statusCheck(reqId, acqOrder, credential);
			expect(cancelled.failure_source).toBe('USER');
			expect(cancelled.failure_code).toBe('CANCELLED');
			expect(cancelled.failure_step).toBe('AUTHORIZATION');

			axios.get.mockResolvedValueOnce({
				data: {
					transaction: [
						{
							result: 'FAILURE',
							transaction: { receipt: 'RCP-5' },
							response: { gatewayCode: 'AUTHENTICATION_FAILED' },
						},
					],
				},
			});

			const threeDs = await client.statusCheck(reqId, acqOrder, credential);
			expect(threeDs.failure_source).toBe('ACQUIRER');
			expect(threeDs.failure_code).toBe('AUTHENTICATION_FAILED');
			expect(threeDs.failure_message).toBe('Mastercard payment failed (AUTHENTICATION_FAILED)');
			expect(threeDs.failure_step).toBe('3DS');
		});

		it('does not emit failure_* fields on a SUCCESS result', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					transaction: [
						{
							result: 'SUCCESS',
							transaction: { receipt: 'RCP-6' },
							response: { acquirerMessage: 'Approved' },
						},
					],
				},
			});

			const res = await client.statusCheck(reqId, acqOrder, credential);
			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_code).toBeUndefined();
		});

		it('returns failure when transaction array missing/invalid', async () => {
			axios.get.mockResolvedValueOnce({ data: { notx: true } });

			const res = await client.statusCheck(reqId, acqOrder, credential);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/Invalid transaction response format/i);
			expect(res.raw_response).toEqual({ notx: true });
		});

		it('handles axios error path', async () => {
			const err = new Error('timeout');
			err.response = { data: { code: 'E' } };
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, acqOrder, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('timeout');
			expect(res.raw_response).toEqual({ code: 'E' });
		});
	});

	// ----------------- refund -----------------
	describe('refund', () => {
		const acqOrder = {
			...order,
			curr_code: 'kwd',
			acquirer_info: {
				MID: 'MERCHANT123',
				PASSWORD: 'secret',
				URL: 'https://gateway.mastercard.example.com/',
			},
		};

		it('returns success when "order" key exists', async () => {
			const apiResp = {
				data: {
					result: 'SUCCESS',
					order: { id: 'O1' },
					transaction: { receipt: 'RCPT-999' },
				},
			};
			axios.put.mockResolvedValueOnce(apiResp);

			const res = await client.refund(reqId, acqOrder, credential, 2500);

			// URL includes random txnId suffix; match with regex
			const urlCalled = axios.put.mock.calls[0][0];
			expect(urlCalled).toMatch(
				/^https:\/\/gateway\.mastercard\.example\.com\/api\/rest\/version\/66\/merchant\/MERCHANT123\/order\/TXN001\/transaction\/TXN001\d{4}$/
			);

			// headers & metadata
			const callCfg = axios.put.mock.calls[0][2];
			const expectedAuth = 'Basic ' + Buffer.from('merchant.MERCHANT123:secret').toString('base64');
			expect(callCfg.headers).toEqual(
				expect.objectContaining({
					Authorization: expectedAuth,
					'Content-Type': 'application/json',
				})
			);
			expect(callCfg.metadata).toEqual(
				expect.objectContaining({
					reqId,
					order: expect.any(Object),
					name: expect.any(String),
					type: expect.any(String),
					steps: Steps.refund, // note: index.js uses Steps.refund
				})
			);

			// body
			const body = axios.put.mock.calls[0][1];
			expect(body).toEqual({
				apiOperation: 'REFUND',
				transaction: { amount: 25, currency: 'KWD' }, // 2500/100
			});

			expect(res).toEqual({
				success: true,
				status_code: 'SUCCESS',
				payment_ref: 'RCPT-999',
				payment_id: 'TXN001',
				raw_response: apiResp.data,
			});
		});

		it('returns failure when "order" key missing', async () => {
			const apiResp = { data: { result: 'FAIL', transaction: { receipt: 'X' } } };
			axios.put.mockResolvedValueOnce(apiResp);

			const res = await client.refund(reqId, acqOrder, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toEqual(apiResp.data);
			expect(res.raw_response).toEqual(apiResp.data);
		});

		it('handles axios error path', async () => {
			const err = new Error('bad');
			err.response = { data: { msg: 'oops' } };
			axios.put.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, acqOrder, credential, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toBe('bad');
			expect(res.raw_response).toEqual({ msg: 'oops' });
		});
	});

	// ----------------- parseOrder -----------------
	describe('parseOrder', () => {
		it('splits on "++" and produces array of objects; ignores malformed parts', () => {
			const input = 'a=1&b=2++x=9&y=10++onlykey';
			const out = client.parseOrder(input);
			expect(out).toEqual([
				{ a: '1', b: '2' },
				{ x: '9', y: '10' },
				{}, // "onlykey" yields {}, guarded by length check
			]);
		});
	});
});
