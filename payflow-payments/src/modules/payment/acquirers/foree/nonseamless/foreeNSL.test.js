const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { ForeeNonSeamlessClient } = require('./index.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('ForeeNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-FOREE-1';

	const baseOrder = {
		_id: 'OID-FR-1',
		amount: 2500,
		curr_code: 'PKR',
		trans_id: 'TXN-FR-001',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_email: 'ada@calc.example',
		customer_mobile: '9999999999',
		pg_cancel_url: 'https://merchant.example/cancel',
		acquirer_transaction_id: 'FR-REF-1',
	};

	const credential = {
		API_KEY: 'FOREE-KEY-1',
		BASE_URL: 'https://api-sandbox.foreebill.com/',
		BILLER_NAME: 'TILL-1',
		CHECKOUT_URL: 'https://checkout-sandbox.foree.co/checkout.js',
	};

	const statusResponse = (bill) => ({
		data: {
			response_code: 0,
			response_data: { bill },
		},
	});

	beforeEach(() => {
		client = new ForeeNonSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	describe('statusCheck failure classification', () => {
		it('expired bill returns flat failure_* fields classified as USER', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					bill_status: 'expired',
					reference_number: 'FR-REF-1',
					transaction_ref_id: 'FR-TXN-1',
					instrument_type: 'card',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('expired');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('expired');
			expect(res.data.failure_message).toMatch(/expired before payment/);
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			expect(res.data.failure_action).toBeNull();
		});

		it('cancelled bill is classified as USER', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					bill_status: 'cancelled',
					reference_number: 'FR-REF-1',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toMatch(/cancelled by the customer/);
		});

		it('unknown terminal status is classified as ACQUIRER with an explicit message', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					bill_status: 'failed',
					reference_number: 'FR-REF-1',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('failed');
			expect(res.data.failure_message).toBe('Foree bill payment failed. Status: failed');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('unpaid (pending) carries no failure_* fields', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					bill_status: 'unpaid',
					reference_number: 'FR-REF-1',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('unpaid');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
		});

		it('paid carries no failure_* fields', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					bill_status: 'paid',
					reference_number: 'FR-REF-1',
					transaction_ref_id: 'FR-TXN-OK',
					instrument_type: 'card',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('paid');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
		});
	});

	describe('createOrder failure classification', () => {
		it('import_bill rejection persists an ACQUIRER failure_reason and returns flat failure_* fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: { response_code: 100, response_message: 'Invalid sub biller' },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('100');
			expect(res.failure_message).toBe('Invalid sub biller');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '100',
						message: 'Invalid sub biller',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('network error persists an OUR_END failure_reason with step CREATE_ORDER', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.failure_source).toBe('OUR_END');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'timeout',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('HTTP error carrying a Foree error body persists an ACQUIRER failure_reason', async () => {
			const err = new Error('Request failed with status code 400');
			err.isAxiosError = true;
			err.response = {
				status: 400,
				data: { response_code: 422, response_message: 'Duplicate CRN' },
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '422',
						message: 'Duplicate CRN',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('success path does not write a failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: { response_code: 0, response_data: { bill: { reference_number: 'FR-NEW-1' } } },
			});

			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(res.render_data.view_name).toBe('foree');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});
	});

	describe('webhook failure classification', () => {
		const expiredHook = {
			response_data: {
				bill: {
					bill_status: 'expired',
					business_crn: 'TXN-FR-001',
					reference_number: 'FR-REF-1',
					transaction_ref_id: 'FR-TXN-9',
					paid_amount: '0',
				},
			},
		};

		it('expired webhook persists a USER failure_reason in the $set with step WEBHOOK', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-FR-1', trans_id: 'TXN-FR-001' });

			const res = await client.webhook(expiredHook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{
					$set: expect.objectContaining({
						status: 'EXPIRED',
						failure_reason: expect.objectContaining({
							source: 'USER',
							code: 'expired',
							message: expect.stringMatching(/expired before payment/),
							step: 'WEBHOOK',
						}),
					}),
				},
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('EXPIRED');
		});

		it('unknown failure status webhook persists an ACQUIRER failure_reason', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-FR-1', trans_id: 'TXN-FR-001' });

			const res = await client.webhook({
				response_data: {
					bill: { ...expiredHook.response_data.bill, bill_status: 'failed' },
				},
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{
					$set: expect.objectContaining({
						status: 'FAIL',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: 'failed',
							step: 'WEBHOOK',
						}),
					}),
				},
				{ new: true, lean: true }
			);
			expect(res.status_code).toBe('FAIL');
		});

		it('paid webhook does not add failure_reason to the update', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-FR-1', trans_id: 'TXN-FR-001' });

			const res = await client.webhook({
				response_data: {
					bill: { ...expiredHook.response_data.bill, bill_status: 'paid', paid_amount: '2500' },
				},
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{ $set: { status: 'CAPTURED' } },
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('unpaid webhook maps to PENDING without failure_reason', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-FR-1', trans_id: 'TXN-FR-001' });

			const res = await client.webhook({
				response_data: {
					bill: { ...expiredHook.response_data.bill, bill_status: 'unpaid' },
				},
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				expect.any(Object),
				{ $set: { status: 'PENDING' } },
				{ new: true, lean: true }
			);
			expect(res.status_code).toBe('PENDING');
		});
	});
});
