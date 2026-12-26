const { EasebuzzSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

describe('EasebuzzSeamlessClient', () => {
	let client;
	const reqId = 'REQ-EB-SL';
	const credential = { KEY: 'key_abc', SALT: 'salt_123', BASE_URL: 'https://testpay.easebuzz.in' };

	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 499.0,
		ord_title: 'Order title',
		desc: 'Test Pay',
		customer_first_name: 'John',
		customer_last_name: 'D',
		customer_email: 'jd@example.com',
		customer_mobile: '9999999999',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'John D',
			},
		},
	};

	beforeEach(() => {
		client = new EasebuzzSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({ acknowledged: true });
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('persists OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, baseOrder, null, { KEY: '', SALT: '' });
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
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
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('initiateLink success + submitCard returns a 3DS url -> POST_FORM action_url', async () => {
			// 1st axios.post = initiateLink, 2nd = _submitCard
			axios.post
				.mockResolvedValueOnce({ data: { status: 1, data: 'ACCESSKEY123' } })
				.mockResolvedValueOnce({ data: { status: 1, data: { redirect_url: 'https://bank.acs/3ds' } } });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(axios.post).toHaveBeenCalledTimes(2);
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://bank.acs/3ds',
			});
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'ACCESSKEY123' });
		});

		it('submitCard frictionless success -> redirects to our response handler', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { status: 1, data: 'ACCESSKEY456' } })
				.mockResolvedValueOnce({ data: { status: 1, data: { status: 'success', easepayid: 'EB-1' } } });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'ACCESSKEY456' });
		});

		it('persists ACQUIRER failure_reason (CREATE_ORDER step) when initiateLink is rejected', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 0, data: 'Invalid amount' } });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			// Only initiateLink was called; card submit is skipped.
			expect(axios.post).toHaveBeenCalledTimes(1);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INITIATE_LINK_REJECTED',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason on a synchronous submit-card decline', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { status: 1, data: 'ACCESSKEY789' } })
				.mockResolvedValueOnce({ data: { status: 0, error: 'E401', error_Message: 'Do not honour' } });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'E401',
						message: 'Do not honour',
						step: 'AUTHORIZATION',
					}),
				}
			);
		});

		it('never sends card data through the initiateLink request body', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { status: 1, data: 'ACCESSKEY123' } })
				.mockResolvedValueOnce({ data: { status: 1, data: { redirect_url: 'https://bank.acs/3ds' } } });

			await client.createOrder(reqId, baseOrder, null, credential);

			const initiateBody = String(axios.post.mock.calls[0][1]);
			expect(initiateBody).not.toContain('4111111111111111');
			expect(initiateBody).not.toContain('123');
			// The card-submit request carries the card fields + expiry split.
			const submitBody = String(axios.post.mock.calls[1][1]);
			expect(submitBody).toContain('access_key=ACCESSKEY123');
			expect(submitBody).toContain('card_exp_month=12');
			expect(submitBody).toContain('card_exp_year=2030');
			expect(axios.post.mock.calls[1][2].metadata).toEqual(expect.objectContaining({ steps: Steps.submitCard }));
		});
	});

	describe('statusCheck', () => {
		it('reports success via the retrieve API when no callback is present', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: true, msg: { status: 'success', easepayid: 'EB-9' } } });

			const res = await client.statusCheck(reqId, { ...baseOrder, callbackdata: {} }, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://testpay.easebuzz.in/transaction/v2.1/retrieve',
				expect.any(String),
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.statusCheck }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_id).toBe('EB-9');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { acquirer_transaction_id: 'EB-9' });
		});

		it('classifies a retrieve failure as ACQUIRER with failure_* fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: true, msg: { status: 'failure', error: 'E05', error_Message: 'Do not honour' } },
			});

			const res = await client.statusCheck(reqId, { ...baseOrder, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('failure');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('E05');
			expect(res.data.failure_message).toBe('Do not honour');
		});
	});
});
