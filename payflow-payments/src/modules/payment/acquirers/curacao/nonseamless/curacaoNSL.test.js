const { CuracaoNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('CuracaoNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ123';
	const credential = {
		client_id: 'cid',
		client_secret: 'secret',
		url: 'https://api.curacao.com/',
	};
	const order = {
		trans_id: 'T001',
		amount: 1000,
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
		merchant_order_token: 'M123',
		pg_cancel_url: 'https://cancel',
		_id: 'OID',
		additional_info: { locale: 'en' },
	};

	beforeEach(() => {
		client = new CuracaoNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('generateToken', () => {
		it('resolves with token on success', async () => {
			axios.post.mockResolvedValue({ data: { access_token: 'tok' } });
			const res = await client.generateToken(reqId, { client_id: 'a', client_secret: 'b', url: 'u' });
			expect(axios.post).toHaveBeenCalledWith(
				'uauth',
				'client_id=a&client_secret=b',
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				})
			);
			expect(res).toEqual({
				success: true,
				data: { access_token: 'tok' },
				acquirerDown: false,
				message: 'Token generated successfully',
			});
		});

		it('handles HTTP error with response', async () => {
			const err = new Error('Err');
			err.isAxiosError = true;
			err.response = { data: { message: 'Bad creds' } };
			axios.post.mockRejectedValue(err);

			const res = await client.generateToken(reqId, credential);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/Token generation failed: Bad creds/);
			expect(res.acquirerDown).toBe(false);
		});

		it('handles network error (no response)', async () => {
			const err = new Error('No resp');
			err.isAxiosError = true;
			axios.post.mockRejectedValue(err);

			const res = await client.generateToken(reqId, credential);
			expect(res.success).toBe(false);
			expect(res.acquirerDown).toBe(true);
			expect(res.message).toMatch(/no response from Curacao/);
		});
	});

	describe('createOrder', () => {
		it('renders redirect on session success', async () => {
			// stub token
			jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } });
			// stub session
			axios.post.mockResolvedValueOnce({ data: { status: true, redirect_url: 'https://go' } });

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.render_data.action_url).toBe('https://go');
		});

		it('returns error render on session failure', async () => {
			jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } });
			axios.post.mockResolvedValueOnce({ data: { status: false } });

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Create Order Failed/);
		});

		it('propagates token failure', async () => {
			jest
				.spyOn(client, 'generateToken')
				.mockResolvedValue({ success: false, message: 'no token', acquirerDown: true });
			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('no token');
			expect(res.acquirer_down).toBe(true);
		});
	});

	describe('statusCheck', () => {
		beforeEach(() =>
			jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } })
		);

		it('captures when authorized', async () => {
			// first call: status
			axios.post
				.mockResolvedValueOnce({
					data: { status: 'success', payments_status: 'authorized', payment_id: 'P1', payment_date: 'D1' },
				})
				// second call: capture
				.mockResolvedValueOnce({ data: { status: 'captured', capture_ref: 'cp1' } });

			const res = await client.statusCheck(reqId, order, credential);
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				'https://api.curacao.com/payment/T001/capture',
				expect.objectContaining({
					amount: expect.any(Number),
					memo: expect.any(String),
					merchant_capture_ref: expect.any(String),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Bearer'),
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						steps: Steps.captureOrder,
						name: expect.any(String),
						order: expect.any(Object),
						reqId: expect.any(String),
						type: expect.any(String),
					}),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('captured');
		});

		it('voids when capture fails', async () => {
			axios.post
				.mockResolvedValueOnce({
					data: { status: 'success', payments_status: 'authorized', payment_id: 'P1', payment_date: 'D1' },
				})
				.mockRejectedValueOnce(new Error('cap fail'))
				.mockResolvedValueOnce({ data: { status: 'voided' } });

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('voided');
		});

		it('returns false when not authorized', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'success', payments_status: 'failed' } });
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
		});

		it('handles token failure', async () => {
			client.generateToken.mockResolvedValueOnce({ success: false, message: 'no tok', acquirerDown: false });
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('no tok');
		});
	});

	describe('refund', () => {
		beforeEach(() =>
			jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } })
		);

		it('handles API error', async () => {
			const err = new Error('Fail');
			err.isAxiosError = true;
			err.response = { data: { message: 'Bad' }, status: 400 };
			axios.post.mockRejectedValue(err);

			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
			expect(res.error_code).toBe(400);
		});

		it('handles token failure', async () => {
			client.generateToken.mockResolvedValueOnce({ success: false, message: 'no tok', acquirerDown: true });
			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toBe('no tok');
			expect(res.acquirer_down).toBe(true);
		});
	});

	describe('webhook', () => {
		const hook = { status: 'success', payment_id: 'P1', capture_ref: 'C1', captured_amount: 123 };

		it('updates and returns on success', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ id: 'ORD_UPDATED' });
			const res = await client.webhook(hook);
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'P1' },
				{ status: 'CAPTURED', acquirer_transaction_id: 'C1' }
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('handles DB error', async () => {
			Order.findOneAndUpdate.mockRejectedValue(new Error('DB fail'));
			const res = await client.webhook(hook);
			expect(res.success).toBe(false);
			expect(res.error).toBeInstanceOf(Error);
		});
	});

	describe('failure classification', () => {
		beforeEach(() =>
			jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } })
		);

		it('createOrder persists ACQUIRER failure_reason and returns flat fields on session decline', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: false, code: 'ERR01', message: 'Session refused' } });

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('ERR01');
			expect(res.failure_message).toBe('Session refused');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'ERR01',
						message: 'Session refused',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('createOrder classifies exceptions without an acquirer body as OUR_END', async () => {
			const err = new Error('socket hang up');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('statusCheck emits ACQUIRER failure fields on failed state', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'success', payments_status: 'failed', message: 'Insufficient wallet balance' },
			});

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('failed');
			expect(res.data.failure_message).toBe('Insufficient wallet balance');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('statusCheck maps customer cancellation to USER', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'success', payments_status: 'cancelled' } });

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('cancelled');
			expect(res.data.failure_message).toBe('Curacao payment cancelled');
		});

		it('statusCheck emits no failure fields on pending state', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 'success', payments_status: 'pending' } });

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('statusCheck emits CAPTURE step failure when capture is declined and payment voided', async () => {
			axios.post
				.mockResolvedValueOnce({
					data: { status: 'success', payments_status: 'authorized', payment_id: 'P1', payment_date: 'D1' },
				})
				.mockResolvedValueOnce({ data: { status: 'failed', message: 'Capture refused' } })
				.mockResolvedValueOnce({ data: { status: 'voided' } });

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('voided');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Capture refused');
			expect(res.data.failure_step).toBe('CAPTURE');
		});

		it('webhook writes failure_reason for explicit failure states', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ id: 'O1' });

			const res = await client.webhook({ status: 'failed', payment_id: 'P1', message: 'Declined by wallet' });
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'P1' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'failed',
						message: 'Declined by wallet',
						step: 'WEBHOOK',
					}),
				})
			);
		});

		it('webhook does not write failure_reason on unknown catch-all state', async () => {
			Order.findOneAndUpdate.mockResolvedValue({ id: 'O1' });

			await client.webhook({ status: 'created', payment_id: 'P1' });
			const updateArg = Order.findOneAndUpdate.mock.calls[0][1];
			expect(updateArg.failure_reason).toBeUndefined();
		});
	});

	describe('balanceSession', () => {
		it('returns data on success', async () => {
			jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } });
			axios.post.mockResolvedValue({ data: { bal: 500 } });

			const res = await client.balanceSession(reqId, credential);
			expect(res.status).toBe(true);
			expect(res.data).toEqual({ bal: 500 });
		});

		it('handles token missing', async () => {
			jest.spyOn(client, 'generateToken').mockResolvedValue({ success: false, acquirerDown: false });
			const res = await client.balanceSession(reqId, credential);
			expect(res.status).toBe(false);
			expect(res.code).toBe(401);
		});
	});
});
