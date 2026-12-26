const { CheckoutSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');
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

describe('CheckoutSeamlessClient', () => {
	let client;

	const credential = {
		TOKEN_URL: 'https://auth.checkout.com/oauth/token',
		ORDER_URL: 'https://api.sandbox.checkout.com/payments',
		STATUS_URL: 'https://api.sandbox.checkout.com/payments/',
		CARD_TOKEN_URL: 'https://api.sandbox.checkout.com/tokens',
		PUBLIC_API_KEY: 'pk_test_123',
		ACCESS_KEY_ID: 'ck_abc',
		ACCESS_VALUE: 'sk_def',
		CHANNEL_ID: 'pc_123',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'inr',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		desc: 'Test Pay',
		payment_method_details: {},
	};

	beforeEach(() => {
		client = new CheckoutSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------------- getAccessToken ----------------
	describe('getAccessToken', () => {
		it('posts form data with Basic auth and returns access_token', async () => {
			axios.post.mockResolvedValueOnce({ data: { access_token: 'AT' } });

			const tok = await client.getAccessToken(credential);

			expect(axios.post).toHaveBeenCalledTimes(1);
			const [calledUrl, calledBody, calledCfg] = axios.post.mock.calls[0];

			expect(calledUrl).toBe(credential.TOKEN_URL);
			expect(String(calledBody)).toBe(
				new URLSearchParams({ grant_type: 'client_credentials', scope: 'gateway' }).toString()
			);

			const expectedAuth =
				'Basic ' + Buffer.from(`${credential.ACCESS_KEY_ID}:${credential.ACCESS_VALUE}`).toString('base64');

			expect(calledCfg.headers).toEqual(
				expect.objectContaining({
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: expectedAuth,
				})
			);
			expect(calledCfg.metadata).toEqual(expect.objectContaining({ steps: Steps.getAccessToken }));

			expect(tok).toBe('AT');
		});
	});

	// ---------------- createCardToken ----------------
	describe('createCardToken', () => {
		it('calls /tokens with public key and returns data', async () => {
			const source = {
				type: 'card',
				number: '4111111111111111',
				expiry_month: 12,
				expiry_year: 2030,
				name: 'A B',
				cvv: '123',
			};
			axios.post.mockResolvedValueOnce({ data: { token: 'ctok_1' } });

			const res = await client.createCardToken(source, credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential.CARD_TOKEN_URL,
				expect.objectContaining({
					type: 'card',
					number: source.number,
					expiry_month: source.expiry_month,
					expiry_year: source.expiry_year,
					name: source.name,
					cvv: source.cvv,
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: credential.PUBLIC_API_KEY,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({ steps: Steps.createCardToken }),
				})
			);
			expect(res).toEqual({ token: 'ctok_1' });
		});

		it('returns {} on error', async () => {
			axios.post.mockRejectedValueOnce(new Error('fail'));
			const res = await client.createCardToken({}, credential);
			expect(res).toEqual({});
		});
	});

	// ---------------- createPayment ----------------
	describe('createPayment', () => {
		it('posts payment with bearer auth and idempotency key', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'pay_1', _links: { redirect: { href: 'https://redir' } } },
			});
			const data = { x: 1 };
			const res = await client.createPayment(data, 'AT', credential, 'idem_1');

			expect(axios.post).toHaveBeenCalledWith(
				credential.ORDER_URL,
				data,
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: 'Bearer AT',
						'Content-Type': 'application/json',
						'Cko-Idempotency-Key': 'idem_1',
					}),
					metadata: expect.objectContaining({ steps: Steps.createPayment }),
				})
			);

			expect(res).toEqual({ id: 'pay_1', _links: { redirect: { href: 'https://redir' } } });
		});
	});

	// ---------------- createOrder ----------------
	describe('createOrder', () => {
		it('CARD flow -> tokenizes card, creates payment, updates order and returns POST_FORM redirect', async () => {
			const order = {
				...baseOrder,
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

			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');
			jest.spyOn(client, 'createCardToken').mockResolvedValueOnce({ token: 'ctok_1' });
			jest
				.spyOn(client, 'createPayment')
				.mockResolvedValueOnce({ id: 'pid_1', _links: { redirect: { href: 'https://go' } } });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ1', order, {}, credential);

			expect(client.getAccessToken).toHaveBeenCalled();
			expect(client.createCardToken).toHaveBeenCalled();
			expect(client.createPayment).toHaveBeenCalled();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'pid_1' });

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://go',
			});
		});

		it('UPI flow -> uses id source and returns redirect from createPayment', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi_id: 'user@upi' },
			};

			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');
			const sp = jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				id: 'pid_2',
				_links: { redirect: { href: 'https://upi-redirect' } },
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ2', order, {}, credential);

			expect(sp.mock.calls[0][0]).toEqual(
				expect.objectContaining({
					source: expect.objectContaining({ type: 'id', id: 'user@upi' }),
					amount: Math.round(order.amount * 100),
				})
			);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://upi-redirect');
		});

		it('returns error render when token generation fails', async () => {
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce(undefined);

			const res = await client.createOrder(
				'REQ3',
				{ ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } },
				{},
				credential
			);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/Token generation failed/);
		});

		it('returns error render when payment has no redirect link', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi_id: 'user@upi' },
			};

			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ id: 'pid_3' }); // no _links.redirect

			const res = await client.createOrder('REQ4', order, {}, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/Checkout payment failed/);
		});

		it('persists ACQUIRER failure_reason on a synchronous decline', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi_id: 'user@upi' },
			};

			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				id: 'pid_4',
				approved: false,
				status: 'Declined',
				response_code: '20005',
				response_summary: 'Declined - Do not honour',
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ4A', order, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '20005',
						message: 'Declined - Do not honour',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when createPayment throws', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi_id: 'user@upi' },
			};

			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');
			const err = new Error('Request failed with status code 422');
			err.response = { status: 422, data: { error_type: 'request_invalid', error_codes: ['currency_invalid'] } };
			jest.spyOn(client, 'createPayment').mockRejectedValueOnce(err);
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ4B', order, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: '422',
						message: 'currency_invalid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	// ---------------- statusCheck ----------------
	describe('statusCheck', () => {
		it('returns normalized success payload', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_100' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');

			const s = { status: 'Captured', reference: 'REF1', id: 'pid_100' };
			axios.get.mockResolvedValueOnce({ data: s });

			const res = await client.statusCheck('REQ5', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${credential.STATUS_URL}${order.temp_order_id}`,
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer AT' }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data).toEqual({
				status_code: 'Captured',
				payment_ref: 'REF1',
				payment_id: 'pid_100',
				raw_response: s,
			});
		});

		it('returns flat failure_* fields on a declined payment (AUTHORIZATION step)', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_101' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');

			const s = {
				status: 'Declined',
				reference: 'REF2',
				id: 'pid_101',
				response_code: '20005',
				response_summary: 'Declined - Do not honour',
			};
			axios.get.mockResolvedValueOnce({ data: s });

			const res = await client.statusCheck('REQ5A', order, credential);

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'Declined',
					failure_source: 'ACQUIRER',
					failure_code: '20005',
					failure_message: 'Declined - Do not honour',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('returns 3DS failure_step when three_ds authentication failed', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_102' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');

			const s = {
				status: 'Declined',
				reference: 'REF3',
				id: 'pid_102',
				response_code: '20153',
				response_summary: '3DS authentication failed',
				three_ds: { authentication_response: 'N' },
			};
			axios.get.mockResolvedValueOnce({ data: s });

			const res = await client.statusCheck('REQ5B', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '20153',
					failure_message: '3DS authentication failed',
					failure_step: '3DS',
				})
			);
		});

		it('falls back to a generic message and status as code when Checkout omits response fields', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_103' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');

			axios.get.mockResolvedValueOnce({ data: { status: 'Expired', reference: 'REF4', id: 'pid_103' } });

			const res = await client.statusCheck('REQ5C', order, credential);

			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'Expired',
					failure_message: 'Checkout payment Expired',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('does not add failure_* fields for non-failure states', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_104' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');

			axios.get.mockResolvedValueOnce({ data: { status: 'Pending', reference: 'REF5', id: 'pid_104' } });

			const res = await client.statusCheck('REQ5D', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('fails when temp_order_id is missing', async () => {
			const res = await client.statusCheck('REQ6', { ...baseOrder }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.message).toMatch(/Missing temp_order_id/);
		});

		it('fails when token generation fails', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_x' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce(null);

			const res = await client.statusCheck('REQ7', order, credential);
			expect(res.success).toBe(false);
			expect(res.data.message).toMatch(/Token generation failed/);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
		});
	});

	// ---------------- refund ----------------
	describe('refund', () => {
		it('posts refund with converted amount and returns normalized success', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_200' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');
			convertRefundAmount.mockReturnValueOnce(5555); // cents
			axios.post.mockResolvedValueOnce({ data: { status: 'Pending', id: 'rf_1' } });

			const res = await client.refund('REQ8', order, credential, 55.55);

			expect(axios.post).toHaveBeenCalledTimes(1);
			const [calledUrl, calledPayload, calledCfg] = axios.post.mock.calls[0];

			expect(calledUrl).toBe(`${credential.ORDER_URL}/${order.temp_order_id}/refunds`);
			expect(calledPayload).toEqual({ amount: 5555 });
			expect(calledCfg.headers).toEqual(
				expect.objectContaining({
					Authorization: 'Bearer AT',
					'Content-Type': 'application/json',
					'Cko-Idempotency-Key': expect.any(String),
				})
			);
			expect(calledCfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refund }));

			expect(res).toEqual({
				success: true,
				status_code: 'Pending',
				refundid: 'rf_1',
				raw_response: { status: 'Pending', id: 'rf_1' },
			});
		});

		it('returns normalized error on failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'pid_300' };
			jest.spyOn(client, 'getAccessToken').mockResolvedValueOnce('AT');

			const err = new Error('Bad');
			err.response = { status: 400, data: { message: 'Bad' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ9', order, credential, 10);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
			expect(res.error_code).toBe(400);
			expect(res.raw_response).toEqual({ message: 'Bad' });
		});
	});

	// ---------------- charge (not implemented) ----------------
	describe('charge', () => {
		it('returns not implemented', async () => {
			const res = await client.charge();
			expect(res).toEqual({ status: false, message: 'Charge not implemented for Checkout' });
		});
	});
});
