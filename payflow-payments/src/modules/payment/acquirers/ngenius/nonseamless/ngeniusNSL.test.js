const { NgeniusNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
// --- Mocks ---
jest.mock('../../../../../shared/axios/axiosLogger.js', () => {
	const fn = jest.fn(); // make it callable: axios(opts)
	fn.post = jest.fn(); // optional; not used by this client but handy
	fn.get = jest.fn(); // optional; not used by this client but handy
	return fn;
});

jest.mock('../../../../../database/models/order.js');
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

// convertRefundAmount is used internally by refund(); keep it predictable for tests
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: (amt) => amt * 100, // simulate "to minor units"
}));

describe('NgeniusNonSeamlessClient (NSL)', () => {
	let client;
	const reqId = 'REQ123';
	const credential = {
		BASE_URL: 'https://api.ngenius.com',
		OUTLET_ID: 'OUT-123',
		TOKEN_URL: 'https://identity.ngenius.com/token',
		TOKEN_HEADER: 'BASE64TOKENHEADER',
		REALM: 'my-tenant',
		// Refund creds
		URL: 'https://gateway.ngenius.com/',
		MID: 'MID123',
		PASSWORD: 'p@ssW0rd',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TX-999',
		amount: 100,
		curr_code: 'AED',
		customer_email: 'a@b.com',
		acquirer_transaction_id: 'ATX-1',
	};

	beforeEach(() => {
		client = new NgeniusNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('creates order and returns render data on success', async () => {
			jest.spyOn(client, 'createNgeniusOrder').mockResolvedValue({
				_links: { payment: { href: 'https://pay.url?code=abc' } },
				reference: 'REF-123',
			});
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, {}, credential);
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.form_fields.code).toBe('abc');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'REF-123' });
		});

		it('handles createNgeniusOrder failure', async () => {
			jest.spyOn(client, 'createNgeniusOrder').mockRejectedValue(new Error('fail'));
			const res = await client.createOrder(reqId, order, {}, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('error');
		});
	});

	describe('createNgeniusOrder', () => {
		it('posts to Ngenius orders API with correct params', async () => {
			jest.spyOn(client, 'createToken').mockResolvedValue({ access_token: 'tok' });
			axios.mockResolvedValue({ data: { ok: true } });

			const res = await client.createNgeniusOrder(order, {}, credential);

			expect(axios).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `${credential.BASE_URL}/transactions/outlets/${credential.OUTLET_ID}/orders`,
					headers: expect.objectContaining({
						Authorization: 'Bearer tok',
						'Content-Type': 'application/vnd.ni-payment.v2+json',
						Accept: 'application/vnd.ni-payment.v2+json',
					}),
				})
			);
			expect(res).toEqual({ ok: true });
		});
	});

	describe('statusCheck', () => {
		beforeEach(() => {
			jest.spyOn(client, 'createToken').mockResolvedValue({ access_token: 'tok' });
		});

		it('returns success with payment data', async () => {
			axios.mockResolvedValue({
				data: {
					_embedded: {
						payment: [{ state: 'CAPTURED', merchantOrderReference: 'MO1', reference: 'REF1' }],
					},
				},
			});
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('CAPTURED');
			expect(axios).toHaveBeenCalledWith(
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
				})
			);
		});

		it('handles invalid response structure', async () => {
			axios.mockResolvedValue({ data: {} });
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('error');
		});

		it('handles API error', async () => {
			axios.mockRejectedValue(new Error('boom'));
			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
		});
	});

	describe('refund', () => {
		it('returns success when refund order exists', async () => {
			axios.mockResolvedValue({
				data: {
					order: { id: 'OID' },
					transaction: { receipt: 'RCPT' },
					result: 'SUCCESS',
					timeOfRecord: 'NOW',
				},
			});
			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(true);
			expect(res.refundid).toBe('RCPT');
		});

		it('returns failure when order missing', async () => {
			axios.mockResolvedValue({
				data: { error: { explanation: 'Bad', cause: 'CAUSE' } },
			});
			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
		});

		it('handles API error', async () => {
			const err = new Error('fail');
			err.isAxiosError = true;
			err.response = { data: { message: 'Bad' }, status: 400 };
			axios.mockRejectedValue(err);

			const res = await client.refund(reqId, order, credential, 50);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
			expect(res.error_code).toBe(400);
		});
	});

	describe('createToken', () => {
		it('posts to token URL and returns data', async () => {
			axios.mockResolvedValue({ data: { access_token: 'tok' } });
			const res = await client.createToken(credential);
			expect(axios).toHaveBeenCalledWith(
				expect.objectContaining({
					url: credential.TOKEN_URL,
					headers: expect.objectContaining({
						Authorization: `Basic ${credential.TOKEN_HEADER}`,
					}),
				})
			);
			expect(res).toEqual({ access_token: 'tok' });
		});
	});
});
