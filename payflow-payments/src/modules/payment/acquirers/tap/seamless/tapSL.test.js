jest.mock('../../../types.js', () => ({
	viewTypes: { POST_FORM: 'post_form', RENDER: 'render', REDIRECT: 'redirect' },
}));

// --- appUrl used to compose redirect/post urls in payload ---
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

// --- Axios logger stub (prevent importing real logger stack) ---
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
}));

jest.mock('../../../../../database/models/order.js');

const { TAPSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

describe('TAPSeamlessClient (SL)', () => {
	let client;

	const credential = {
		URL: 'https://api.tap.company/v2',
		SECRET_KEY: 'sk_test_abc',
		ORDER_URL: 'https://api.tap.company/v2/charges', // used only for response.action_url in createOrder
	};

	const baseOrder = {
		_id: 'OID123',
		trans_id: 'TXN-1',
		amount: 12345, // in paise (since code divides by 100)
		curr_code: 'inr',
		desc: 'Test order',
		method: 'CAPTURE', // or 'AUTHORIZE'
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
		payment_method_details: {
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30', // MM/YY
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	// Silence noisy logs from the client in error-path tests
	let logSpy;
	beforeAll(() => {
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
	});
	afterAll(() => {
		logSpy.mockRestore();
	});

	beforeEach(() => {
		client = new TAPSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns POST_FORM on success (tokenized + captured)', async () => {
			// 1st axios.post: token generation
			axios.post.mockResolvedValueOnce({ data: { id: 'tok_123' } });
			// 2nd axios.post: /charges capture
			axios.post.mockResolvedValueOnce({ data: { status: true } });

			const res = await client.createOrder('REQ1', { ...baseOrder }, null, credential);

			// Validate token call
			expect(axios.post).toHaveBeenNthCalledWith(
				1,
				`${credential.URL}/tokens`,
				expect.any(Object), // don't assert body here; it gets mutated later
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: `Bearer ${credential.SECRET_KEY}`,
					}),
				})
			);

			// Validate capture call (/charges)
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				`${credential.URL}/charges`,
				expect.objectContaining({
					amount: baseOrder.amount / 100,
					currency: baseOrder.curr_code.toUpperCase(),
					reference: { transaction: baseOrder.trans_id, order: baseOrder.trans_id },
					source: { id: 'tok_123' }, // card deleted, token inserted
					redirect: { url: `https://app.example/core/payment/response/${baseOrder._id}` },
					post: { url: `https://app.example/core/payment/response/${baseOrder._id}` },
				}),
				expect.any(Object)
			);

			// Response
			expect(res.status).toBe(true);
			expect(res.type).toBe('post_form');
			expect(res.action_url).toBe(credential.ORDER_URL);
			expect(res.form).toEqual(
				expect.objectContaining({
					amount: baseOrder.amount / 100,
					currency: 'INR',
					source: { id: 'tok_123' }, // tokenized
				})
			);
		});

		it('still proceeds when token API returns no id (uses raw card in source)', async () => {
			// token returns {status:false} -> no id
			axios.post
				.mockResolvedValueOnce({ data: { status: false } }) // tokens
				.mockResolvedValueOnce({ data: { status: true } }); // charges

			const res = await client.createOrder('REQ2', { ...baseOrder }, null, credential);

			// 2nd call (capture) receives source.card (not replaced with token)
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				`${credential.URL}/charges`,
				expect.objectContaining({
					source: {
						card: expect.objectContaining({
							number: baseOrder.payment_method_details.card_details.card_number,
							exp_month: '12',
							exp_year: '2030',
							cvc: '123',
							name: 'A B',
						}),
					},
				}),
				expect.any(Object)
			);

			expect(res.status).toBe(true);
			expect(res.type).toBe('post_form');
		});

		it('renders error when capture/authorize returns status=false', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { id: 'tok_X' } }) // tokens
				.mockResolvedValueOnce({ data: { status: false } }); // charges -> failed

			const res = await client.createOrder('REQ3', { ...baseOrder }, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe('render');
			expect(res.render_data).toEqual(
				expect.objectContaining({
					view_name: 'error',
					message: 'TAP payment failed',
				})
			);
		});

		it('uses /authorize endpoint when order.method="AUTHORIZE"', async () => {
			const authOrder = { ...baseOrder, method: 'AUTHORIZE' };

			axios.post
				.mockResolvedValueOnce({ data: { id: 'tok_AUTH' } }) // tokens
				.mockResolvedValueOnce({ data: { status: true } }); // authorize success

			const res = await client.createOrder('REQ4', authOrder, null, credential);

			// 2nd call must hit /authorize
			expect(axios.post).toHaveBeenNthCalledWith(
				2,
				`${credential.URL}/authorize`,
				expect.any(Object),
				expect.any(Object)
			);

			expect(res.status).toBe(true);
			expect(res.type).toBe('post_form');
		});

		it('throws validation error on invalid expiration format (no "/")', async () => {
			const bad = {
				...baseOrder,
				payment_method_details: {
					card_details: { ...baseOrder.payment_method_details.card_details, exp_date: '1230' },
				},
			};

			const res = await client.createOrder('REQ5', bad, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe('render');
			expect(res.render_data.message).toBe('Invalid expiration date format');
		});
	});

	describe('createOrder failure classification', () => {
		it('persists an OUR_END failure_reason when capture/authorize fails with no acquirer error body', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { id: 'tok_X' } }) // tokens
				.mockResolvedValueOnce({ data: { status: false } }); // charges helper catch shape

			await client.createOrder('REQ6', { ...baseOrder }, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: null,
						message: 'TAP payment failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists an ACQUIRER failure_reason when TAP answers with a response code and no status', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { id: 'tok_Y' } }) // tokens
				.mockResolvedValueOnce({ data: { response: { code: '105', message: 'Insufficient funds' } } }); // charges

			const res = await client.createOrder('REQ7', { ...baseOrder }, null, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '105',
						message: 'Insufficient funds',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists an OUR_END failure_reason with step CREATE_ORDER on thrown validation errors', async () => {
			const bad = {
				...baseOrder,
				payment_method_details: {
					card_details: { ...baseOrder.payment_method_details.card_details, exp_date: '1230' },
				},
			};

			await client.createOrder('REQ8', bad, null, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Invalid expiration date format',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('does not write a failure_reason on success', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { id: 'tok_OK' } }) // tokens
				.mockResolvedValueOnce({ data: { status: true } }); // charges

			const res = await client.createOrder('REQ9', { ...baseOrder }, null, credential);

			expect(res.status).toBe(true);
			expect(Order.updateOne).not.toHaveBeenCalled();
		});
	});

	describe('generateCardToken', () => {
		it('returns data when axios resolves', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'tok_OK' } });

			const out = await client.generateCardToken(
				{ card: { number: '4111', exp_month: '01', exp_year: '2030', cvc: '111', name: 'X' } },
				credential
			);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.URL}/tokens`,
				expect.any(Object),
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: `Bearer ${credential.SECRET_KEY}` }),
				})
			);
			expect(out).toEqual({ id: 'tok_OK' });
		});

		it('returns {status:false} when axios throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('down'));

			const out = await client.generateCardToken({ card: {} }, credential);
			expect(out).toEqual({ status: false });
		});
	});

	describe('captureOrAuthorize', () => {
		it('posts to /charges for CAPTURE and returns data', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: true, id: 'charge_1' } });

			const out = await client.captureOrAuthorize({ method: 'CAPTURE' }, { foo: 'bar' }, credential);

			expect(axios.post).toHaveBeenCalledWith(
				`${credential.URL}/charges`,
				{ foo: 'bar' },
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: `Bearer ${credential.SECRET_KEY}` }),
				})
			);
			expect(out).toEqual({ status: true, id: 'charge_1' });
		});

		it('posts to /authorize for AUTHORIZE and returns data', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: true, id: 'auth_1' } });

			const out = await client.captureOrAuthorize({ method: 'AUTHORIZE' }, { foo: 'bar' }, credential);

			expect(axios.post).toHaveBeenCalledWith(`${credential.URL}/authorize`, { foo: 'bar' }, expect.any(Object));
			expect(out).toEqual({ status: true, id: 'auth_1' });
		});

		it('returns {status:false} when axios throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('tap down'));
			const out = await client.captureOrAuthorize({ method: 'CAPTURE' }, { foo: 'bar' }, credential);
			expect(out).toEqual({ status: false });
		});
	});

	describe('statusCheck', () => {
		it('returns not implemented stub', async () => {
			const res = await client.statusCheck('REQZ', {}, credential);
			expect(res).toEqual({ status: false, message: 'TAP status check not implemented' });
		});
	});
});
