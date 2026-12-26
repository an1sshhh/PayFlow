const { PaylerNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('PaylerNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-PAYER';

	const credential = {
		URL: 'https://payler.example.com/',
		PAYMENT_KEY: 'key123',
		PAYMENT_PASSWORD: 'pass123',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'ORD-1001',
		amount: 123, // multiplies by 100 in StartSession
		curr_code: 'KGS',
		customer_email: 'u@x.y',
		additional_info: { lang: 'ru' },
		acquirer_info: {
			URL: 'https://payler.example.com/',
			PAYMENT_KEY: 'key123',
			PAYMENT_PASSWORD: 'pass123',
		},
	};

	beforeEach(() => {
		client = new PaylerNonSeamlessClient();
		jest.clearAllMocks();
	});

	//
	// createOrder
	//
	describe('createOrder', () => {
		it('returns render payload with processed HTML when session + pay succeed', async () => {
			// StartSession
			axios.post
				.mockResolvedValueOnce({ data: { session_id: 'SID-1' } })
				// Pay?session_id=...
				.mockResolvedValueOnce({
					headers: { 'content-type': 'text/html; charset=utf-8' },
					data: '<form action="/gapi/v1/Submit"><img src="/static/logo.png"></form>',
				});

			const res = await client.createOrder(reqId, order, null, credential);

			// expects a render with custom payer form
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('process_nonseamless_form_payer');
			expect(res.render_data.form).toEqual(expect.objectContaining({ session_id: 'SID-1', _id: order._id }));
			// action_url is the transformed HTML string returned by getPaymentURL
			expect(typeof res.render_data.action_url).toBe('string');
			expect(res.render_data.action_url).toContain('https://payler.example.com/gapi/v1/Submit');
			expect(res.render_data.action_url).toContain('https://payler.example.com/static/');
		});

		it('handles session creation failure (no session_id) -> error render', async () => {
			axios.post.mockResolvedValueOnce({ data: { message: 'bad session' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Session issue|bad session/i);
		});

		it('handles axios network error (no response) -> acquirer_down true', async () => {
			const err = new Error('down');
			err.isAxiosError = true;
			// first call (StartSession) fails with network/no response
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toMatch(/no response from Payler/i);
		});

		it('session failure with Payler error body -> ACQUIRER failure_reason persisted + flat fields returned', async () => {
			axios.post.mockResolvedValueOnce({ data: { error: { code: 23, message: 'Invalid amount' } } });
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('23');
			expect(res.failure_message).toBe('Invalid amount');
			expect(res.failure_step).toBe('CREATE_ORDER');

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '23',
						message: 'Invalid amount',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('session failure without error body -> OUR_END failure_reason persisted', async () => {
			axios.post.mockResolvedValueOnce({ data: { message: 'bad session' } });
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_message).toBe('bad session');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({ source: 'OUR_END', step: 'CREATE_ORDER' }),
				}
			);
		});

		it('network error in catch -> OUR_END failure_reason persisted + flat fields returned', async () => {
			const err = new Error('down');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toMatch(/no response from Payler/i);
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('HTTP error with Payler error body in catch -> ACQUIRER failure_reason', async () => {
			const err = new Error('bad');
			err.isAxiosError = true;
			err.response = { status: 400, data: { error: { code: 5, message: 'Order not found' } } };
			axios.post.mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('5');
			expect(res.failure_message).toBe('Order not found');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});
	});

	//
	// statusCheck
	//
	describe('statusCheck', () => {
		it('Authorized -> makes charge -> success true with charge data', async () => {
			// GetStatus
			axios.post
				.mockResolvedValueOnce({ data: { status: 'Authorized' } })
				// Charge
				.mockResolvedValueOnce({ data: { status: 'Charged', order_id: 'ORD-1001' } });

			const res = await client.statusCheck(reqId, order);

			// GetStatus called with params in config
			expect(axios.post).toHaveBeenNthCalledWith(
				1,
				'https://payler.example.com/gapi/GetStatus',
				null,
				expect.objectContaining({
					params: { Key: credential.PAYMENT_KEY, order_id: order.trans_id },
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({
						reqId,
						order,
						steps: Steps.statusCheck,
					}),
				})
			);

			// Charge called with qs body (string) and metadata
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				'https://payler.example.com/gapi/Charge',
				expect.any(String),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({ steps: Steps.charge }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Charged');
			expect(res.data.payment_id).toBe('ORD-1001');
			expect(res.data.raw_response).toEqual(
				expect.objectContaining({ success: true, data: { status: 'Charged', order_id: 'ORD-1001' } })
			);
		});

		it('Authorized -> charge fails -> returns render error', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { status: 'Authorized' } }) // GetStatus
				.mockRejectedValueOnce(Object.assign(new Error('net'), { isAxiosError: true })); // Charge (network)

			const res = await client.statusCheck(reqId, order);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/capture failed/i);
		});

		it('Non-Authorized -> returns render error with status', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Declined' } });

			const res = await client.statusCheck(reqId, order);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Transaction failed with status: Declined/);
			expect(res.raw_response).toEqual({ status: 'Declined' });
		});

		it('handles axios error with response message', async () => {
			const err = new Error('x');
			err.isAxiosError = true;
			err.response = { data: { message: 'Oops' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Oops');
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Payment status check failed/i);
		});

		it('Rejected -> emits ACQUIRER failure fields in data (step AUTHORIZATION)', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Rejected' } });

			const res = await client.statusCheck(reqId, order);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: null,
					failure_message: 'Payment rejected by Payler',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('Rejected with 3DS error message -> failure_step 3DS with acquirer code/message', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'Rejected', error: { code: 152, message: '3DS authentication failed' } },
			});

			const res = await client.statusCheck(reqId, order);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '152',
					failure_message: '3DS authentication failed',
					failure_step: '3DS',
				})
			);
		});

		it('pending status (Created) -> no failure fields emitted', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Created' } });

			const res = await client.statusCheck(reqId, order);

			expect(res.success).toBe(false);
			expect(res.data).toBeUndefined();
		});

		it('Authorized -> charge network failure -> OUR_END failure fields with step CAPTURE', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { status: 'Authorized' } }) // GetStatus
				.mockRejectedValueOnce(Object.assign(new Error('net'), { isAxiosError: true })); // Charge (network)

			const res = await client.statusCheck(reqId, order);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'OUR_END',
					failure_step: 'CAPTURE',
				})
			);
		});

		it('Authorized -> charge declined with error body -> ACQUIRER failure fields with step CAPTURE', async () => {
			const chargeErr = new Error('declined');
			chargeErr.isAxiosError = true;
			chargeErr.response = { data: { error: { code: 12, message: 'Charge declined' } } };
			axios.post
				.mockResolvedValueOnce({ data: { status: 'Authorized' } }) // GetStatus
				.mockRejectedValueOnce(chargeErr); // Charge

			const res = await client.statusCheck(reqId, order);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '12',
					failure_message: 'Charge declined',
					failure_step: 'CAPTURE',
				})
			);
		});

		it('statusCheck exception -> OUR_END failure fields with step STATUS_CHECK', async () => {
			const err = new Error('x');
			err.isAxiosError = true;
			err.response = { status: 500, data: { message: 'Oops' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, order);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'OUR_END',
					failure_code: '500',
					failure_message: 'Oops',
					failure_step: 'STATUS_CHECK',
				})
			);
		});
	});

	//
	// refund
	//
	describe('refund', () => {
		it('maps Refunded -> REFUNDED (success true)', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Refunded', id: 'RF-1' } });

			const res = await client.refund(reqId, order, credential, 50);

			expect(axios.post).toHaveBeenCalledWith(
				'https://payler.example.com/gapi/Refund',
				expect.any(String),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({
						reqId,
						order,
						steps: Steps.refundOrder,
					}),
				})
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.refundid).toBe('RF-1');
		});

		it('maps error.code === "20" -> INVALID_AMT (success false)', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Error', error: { code: '20', message: 'Too big' } } });

			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('INVALID_AMT');
			expect(res.message).toBe('Too big');
		});

		it('maps other status -> REFUND_FAILED (success false)', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'Failed', error: { message: 'Nope' } } });

			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.message).toBe('Nope');
		});

		it('handles axios error w/ response -> error_code set and message composed', async () => {
			const err = new Error('bad');
			err.isAxiosError = true;
			err.response = { status: 400, data: { message: 'Bad req' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(false);
			expect(res.error_code).toBe(400);
			expect(res.message).toMatch(/Refund failed: Bad req/);
			expect(res.raw_response).toEqual({ message: 'Bad req' });
		});
	});

	//
	// webhook
	//
	describe('webhook', () => {
		it('updates order and maps Charged -> CAPTURED', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-1' });

			const res = await client.webhook({ status: 'Charged', order_id: order.trans_id });

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith({ trans_id: order.trans_id }, { status: 'CAPTURED' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
		});

		it('maps Pending -> PENDING and handles DB error', async () => {
			Order.findOneAndUpdate.mockRejectedValue(new Error('DB down'));
			const res = await client.webhook({ status: 'Pending', order_id: order.trans_id });

			expect(res.success).toBe(false);
			expect(res.message).toMatch(/Webhook processing error|DB down/);
		});

		it('maps unknown status -> FAIL', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-1' });
			const res = await client.webhook({ status: 'SomethingElse', order_id: order.trans_id });

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith({ trans_id: order.trans_id }, { status: 'FAIL' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAIL');
		});

		it('Rejected -> FAIL with ACQUIRER failure_reason (step WEBHOOK) in the update', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-1' });

			const res = await client.webhook({
				status: 'Rejected',
				order_id: order.trans_id,
				error: { code: 12, message: 'Payment rejected' },
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: order.trans_id },
				{
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '12',
						message: 'Payment rejected',
						step: 'WEBHOOK',
					}),
				}
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAIL');
		});

		it('unknown status FAIL default does not attach failure_reason (gated on Payler failure statuses)', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-1' });

			await client.webhook({ status: 'SomethingElse', order_id: order.trans_id });

			const updateArg = Order.findOneAndUpdate.mock.calls[0][1];
			expect(updateArg.failure_reason).toBeUndefined();
		});
	});
});
