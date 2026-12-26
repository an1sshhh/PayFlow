const { MBankSeamlessAcquirer } = require('./index.js');
const order_model = require('../../../../../../src/database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../../src/database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

describe('MBankSeamlessAcquirer', () => {
	let client;
	const reqId = 'REQ-MB';
	const credential = {
		URL: 'https://mbank.example.com',
		authenticate: 'secret-token',
	};

	const baseOrder = {
		_id: 'OID123',
		trans_id: 'T-MB-1',
		amount: 123, // (will be multiplied by 100)
		curr_code: 'kgs',
		desc: 'test order',
		payment_method_details: {
			mobile_no: '996555000111',
		},
		status: 'PENDING',
		acquirer_info: {
			URL: 'https://mbank.example.com',
			authenticate: 'secret-token',
		},
	};

	beforeEach(() => {
		client = new MBankSeamlessAcquirer();
		jest.clearAllMocks();
	});

	//
	// createOrder (wrapper around processTransaction)
	//
	describe('createOrder', () => {
		it('wraps processTransaction result into redirect payload', async () => {
			const spy = jest.spyOn(client, 'processTransaction').mockResolvedValue({
				status: true,
				type: 'POST_FORM_OTP',
				form: baseOrder,
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(spy).toHaveBeenCalledWith(reqId, baseOrder, credential);
			expect(res).toEqual({
				success: true,
				render_type: 'redirect',
				type: 'POST_FORM_OTP',
				action_url: '',
				form: baseOrder,
				method: 'post',
			});
		});
	});

	//
	// processTransaction
	//
	describe('processTransaction', () => {
		it('success path: phone check OK (code=0) + create order OK (code=110) -> updates DB and returns POST_FORM_OTP', async () => {
			// phone check
			axios.get
				.mockResolvedValueOnce({ data: { code: 0 } })
				// create order
				.mockResolvedValueOnce({ data: { code: 110, txnId: 'TX-1001' } });

			order_model.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.processTransaction(reqId, baseOrder, credential);

			expect(axios.get).toHaveBeenNthCalledWith(
				1,
				`${credential.URL}/check?phone=${baseOrder.payment_method_details.mobile_no}`,
				expect.objectContaining({
					headers: expect.objectContaining({
						authenticate: credential.authenticate,
						Accept: 'application/json',
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						order: baseOrder,
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.createOrder,
					}),
				})
			);

			expect(axios.get).toHaveBeenNthCalledWith(
				2,
				`${credential.URL}/create?phone=${baseOrder.payment_method_details.mobile_no}&amount=${
					Number(baseOrder.amount) * 100
				}&quid=${baseOrder.trans_id}&comment=test`,
				expect.objectContaining({
					headers: expect.objectContaining({
						authenticate: credential.authenticate,
						Accept: 'application/json',
						'Content-Type': 'application/json',
					}),
				})
			);

			expect(order_model.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ acquirer_transaction_id: 'TX-1001' }
			);

			expect(res).toEqual({
				status: true,
				type: 'POST_FORM_OTP',
				form: baseOrder,
				credential,
			});
		});

		it('returns error when payer mobile is missing', async () => {
			const badOrder = { ...baseOrder, payment_method_details: {} };
			const res = await client.processTransaction(reqId, badOrder, credential);

			expect(res.status).toBe(false);
			expect(res.render_type).toBe('RENDER');
			expect(res.render_data.errormsg).toBe('Mobile number required');
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('MOBILE_MISSING');
			expect(res.failure_message).toBe('Payer mobile number missing');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(order_model.updateOne).toHaveBeenCalledWith(
				{ _id: badOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MOBILE_MISSING',
						message: 'Payer mobile number missing',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('phone check failed (non-zero code) -> returns error render with ACQUIRER failure classification', async () => {
			axios.get.mockResolvedValueOnce({ data: { code: 7, comment: 'Not registered' } });

			const res = await client.processTransaction(reqId, baseOrder, credential);

			expect(res.status).toBe(false);
			expect(res.render_type).toBe('RENDER');
			expect(res.render_data.errormsg).toBe('Not registered');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('7');
			expect(res.failure_message).toBe('Not registered');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(order_model.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '7',
						message: 'Not registered',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('create order failed (code != 110) -> returns error render with ACQUIRER failure classification', async () => {
			axios.get
				.mockResolvedValueOnce({ data: { code: 0 } }) // phone OK
				.mockResolvedValueOnce({ data: { code: 999, comment: 'Create refused' } });

			const res = await client.processTransaction(reqId, baseOrder, credential);

			expect(res.status).toBe(false);
			expect(res.render_type).toBe('RENDER');
			expect(res.render_data.errormsg).toBe('Create refused');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('999');
			expect(res.failure_message).toBe('Create refused');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(order_model.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '999',
						message: 'Create refused',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('handles axios/network error -> acquirer_down true and OUR_END failure classification', async () => {
			const err = new Error('network down');
			axios.get.mockRejectedValueOnce(err);

			const res = await client.processTransaction(reqId, baseOrder, credential);

			expect(res.status).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toMatch(/network down/i);
			expect(res.render_type).toBe('RENDER');
			expect(res.render_data.errormsg).toBe('Acquirer service unavailable');
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('network down');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(order_model.updateOne).toHaveBeenCalledWith(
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
		});

		it('does not emit failure fields or write failure_reason on success', async () => {
			axios.get
				.mockResolvedValueOnce({ data: { code: 0 } })
				.mockResolvedValueOnce({ data: { code: 110, txnId: 'TX-1001' } });
			order_model.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.processTransaction(reqId, baseOrder, credential);

			expect(res.status).toBe(true);
			expect(res.failure_source).toBeUndefined();
			expect(order_model.updateOne).not.toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ failure_reason: expect.anything() })
			);
		});
	});

	//
	// statusCheck
	//
	describe('statusCheck', () => {
		it('returns current order status when response has error key', async () => {
			axios.get.mockResolvedValueOnce({ data: { error: 1, comment: 'Unavailable' } });

			const res = await client.statusCheck(reqId, baseOrder);

			expect(axios.get).toHaveBeenCalledWith(
				`${baseOrder.acquirer_info.URL}/status?quid=${baseOrder.trans_id}`,
				expect.objectContaining({
					headers: expect.objectContaining({
						authenticate: baseOrder.acquirer_info.authenticate,
						Accept: 'application/json',
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						order: baseOrder,
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe(baseOrder.status);
			expect(res.payment_id).toBe(baseOrder.trans_id);
			expect(res.message).toBe('Unavailable');
			expect(res.raw_response).toEqual({ error: 1, comment: 'Unavailable' });
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('1');
			expect(res.failure_message).toBe('Unavailable');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('falls back to a generic failure message when the error response has no comment', async () => {
			axios.get.mockResolvedValueOnce({ data: { error: 5 } });

			const res = await client.statusCheck(reqId, baseOrder);

			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('5');
			expect(res.failure_message).toBe('M-Bank reported a transaction error');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('returns gateway status mapping when response has code/txnId', async () => {
			axios.get.mockResolvedValueOnce({ data: { code: 200, txnId: 'MB-TX-9', comment: 'OK' } });

			const res = await client.statusCheck(reqId, baseOrder);

			expect(res.success).toBe(true);
			expect(res.data.status).toBe(true);
			expect(res.data.status_code).toBe(200);
			expect(res.data.acquirer_transaction_id).toBe('MB-TX-9');
			expect(res.data.payment_id).toBe('MB-TX-9');
			expect(res.data.message).toBe('OK');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('handles axios error -> returns render error payload without failure fields', async () => {
			axios.get.mockRejectedValueOnce(new Error('timeout'));

			const res = await client.statusCheck(reqId, baseOrder);

			expect(res.status).toBe(false);
			expect(res.render_type).toBe('RENDER');
			expect(res.render_data.errormsg).toBe('Status check failed');
			expect(res.message).toBe('Status check request failed');
			expect(res.failure_source).toBeUndefined();
		});
	});

	//
	// refund
	//
	describe('refund', () => {
		it('always returns not available', async () => {
			const res = await client.refund(baseOrder, 100);
			expect(res).toEqual({
				status: false,
				message: 'refund service is not available',
			});
		});
	});
});
