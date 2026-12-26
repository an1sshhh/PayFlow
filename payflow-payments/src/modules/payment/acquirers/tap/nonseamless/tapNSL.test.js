const { TAPNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

// Stub convertRefundAmount so tests don't depend on shared utils
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: (amt) => amt,
}));

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('TAPNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-TAP-1';

	const baseOrder = {
		_id: 'OID123',
		amount: 123.45,
		curr_code: 'BHD',
		desc: 'PAYMENT',
		trans_id: 'TXN-001',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_email: 'ada@calc.example',
		customer_mobile: '9999999999',
		acquirer_info: {
			URL: 'https://merchant.tap.api',
			STATUS_URL: 'https://merchant.tap.api/status',
			SECRET_KEY: 'sk_live_merchant',
		},
		additional_info: {
			merchant_id: '  MERCH-42  ',
			country_code: '+91',
		},
		method: 'AUTHORIZE',
	};

	const credential = {
		URL: 'https://benefits.tap.api',
		SECRET_KEY: 'sk_live_benefits',
		BENEFIT_ID: 'BNFT_ID_1',
		PUBLIC_KEY: 'pk_live_123',
	};

	beforeEach(() => {
		client = new TAPNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('buildTapOrderPayload', () => {
		it('builds payload for non-benefits with token source and cleans country code/merchant id', () => {
			const reqBody = { token: 'tok_abc' };
			const p = client.buildTapOrderPayload(baseOrder, reqBody, credential);

			expect(p.amount).toBe(Number(baseOrder.amount));
			expect(p.currency).toBe(baseOrder.curr_code);
			expect(p.reference.transaction).toBe(baseOrder.trans_id);
			expect(p.reference.order).toBe(baseOrder.trans_id);
			expect(p.reference.idempotent).toBe(baseOrder.trans_id);
			expect(p.merchant.id).toBe('MERCH-42'); // trimmed
			expect(p.customer.phone.country_code).toBe('91'); // plus removed
			expect(p.source.id).toBe('tok_abc'); // from reqBody
			expect(p.redirect.url).toMatch(/\/core\/payment\/response\/OID123$/);
			expect(p.post.url).toMatch(/\/core\/acquirer_webhook\/tap$/);
		});

		it('uses BENEFIT_ID as source for BENIFITS flow', () => {
			const ord = { ...baseOrder, desc: 'BENIFITS' };
			const p = client.buildTapOrderPayload(ord, {}, credential);
			expect(p.source.id).toBe(credential.BENEFIT_ID);
		});
	});

	describe('createOrder', () => {
		it('BENEFITS+BHD path delegates to captureOrAuthorize and returns its response', async () => {
			const ord = { ...baseOrder, desc: 'BENIFITS', curr_code: 'BHD' };
			const spy = jest.spyOn(client, 'captureOrAuthorize').mockResolvedValue({
				success: true,
				render_type: 'redirect',
				render_data: { action_url: 'https://redir', form_fields: {}, method: 'POST' },
			});

			const res = await client.createOrder(reqId, ord, {}, credential);
			expect(spy).toHaveBeenCalledWith(reqId, ord, {}, {}, credential);
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.render_data.action_url).toBe('https://redir');
		});

		it('non-benefits path returns process_nonseamless_form_tap render with trimmed URL', async () => {
			const ord = { ...baseOrder, desc: 'PAYMENT' };
			const cred = { ...credential, URL: '  https://tap.form  ' };

			const res = await client.createOrder(reqId, ord, { services: {} }, cred);
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('process_nonseamless_form_tap');
			expect(res.render_data.action_url).toBe('https://tap.form');
			expect(res.render_data.method).toBe('POST');
			expect(res.render_data.form_fields.pk).toBe(credential.PUBLIC_KEY);
			expect(res.render_data.form_fields._id).toBe(String(ord._id));
			expect(res.render_data.form_fields.order).toEqual(ord);
		});

		it('handles thrown errors (e.g., missing _id causes toString error)', async () => {
			const ord = { ...baseOrder, _id: undefined }; // will throw during toString()
			const res = await client.createOrder(reqId, ord, {}, credential);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/Unknown error|Cannot read properties|toString/);
			expect(res.acquirer_down).toBe(false);
		});

		it('persists an OUR_END failure_reason with step CREATE_ORDER on thrown errors', async () => {
			const ord = { ...baseOrder, _id: undefined }; // will throw during toString()
			await client.createOrder(reqId, ord, {}, credential);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: undefined },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('fails fast when acquirer_transaction_id missing', async () => {
			const res = await client.statusCheck(reqId, { ...baseOrder, acquirer_transaction_id: '' });
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/missing/i);
		});

		it('calls AUTHORIZE endpoint, saves temp_order_id when customer.id present', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_1', method: 'AUTHORIZE' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'CH_1',
					response: { code: '000' },
					reference: { order: 'ORD-1' },
					customer: { id: 'CUST_1' },
				},
			});

			const res = await client.statusCheck(reqId, ord);
			expect(axios.get).toHaveBeenCalledWith(
				'https://merchant.tap.api/status/authorize/CH_1',
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Bearer sk_live_merchant'),
						'Content-Type': 'application/json',
						Accept: 'application/json',
					}),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { temp_order_id: 'CUST_1' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('000');
			expect(res.data.acquirer_transaction_id).toBe('CH_1');
			expect(res.data.payment_ref).toBe('CH_1');
			expect(res.data.payment_id).toBe('ORD-1');
		});

		it('calls CHARGES endpoint when method is not AUTHORIZE', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_2', method: 'CHARGE' };
			axios.get.mockResolvedValueOnce({
				data: { id: 'CH_2', response: { code: '200' }, reference: { order: 'O2' } },
			});

			const res = await client.statusCheck(reqId, ord);
			expect(axios.get).toHaveBeenCalledWith('https://merchant.tap.api/status/charges/CH_2', expect.any(Object));
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('200');
		});

		it('handles TAP error with response', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_3' };
			const err = new Error('boom');
			err.response = { data: { message: 'Not found' }, status: 404 };
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, ord);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Not found');
			expect(res.acquirer_down).toBe(false);
		});

		it('handles network error (no response)', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_4' };
			const err = new Error('timeout');
			err.request = {}; // simulate no response
			axios.get.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, ord);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toMatch(/No response/);
		});
	});

	describe('statusCheck failure classification', () => {
		it('DECLINED charge carries flat ACQUIRER failure_* fields in data', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_D', method: 'CHARGE' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'CH_D',
					status: 'DECLINED',
					response: { code: '104', message: 'Declined - Do not honour' },
					reference: { order: 'ORD-D' },
				},
			});

			const res = await client.statusCheck(reqId, ord);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('104'); // status mapping unchanged
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('104');
			expect(res.data.failure_message).toBe('Declined - Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(res.data.failure_action).toBeNull();
		});

		it('CANCELLED charge maps to a USER failure', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_C', method: 'CHARGE' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'CH_C',
					status: 'CANCELLED',
					response: { code: '331', message: 'Charge cancelled by customer' },
					reference: { order: 'ORD-C' },
				},
			});

			const res = await client.statusCheck(reqId, ord);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('331');
			expect(res.data.failure_message).toBe('Charge cancelled by customer');
		});

		it('3DS/authentication failure sets step 3DS', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_3DS', method: 'CHARGE' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'CH_3DS',
					status: 'FAILED',
					response: { code: '412', message: '3D Secure authentication failed' },
					reference: { order: 'ORD-3DS' },
				},
			});

			const res = await client.statusCheck(reqId, ord);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('FAILED charge with no response message falls back to gateway.response', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_G', method: 'CHARGE' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'CH_G',
					status: 'FAILED',
					response: { code: '501' },
					gateway: { response: 'Issuer unavailable' },
					reference: { order: 'ORD-G' },
				},
			});

			const res = await client.statusCheck(reqId, ord);
			expect(res.data.failure_code).toBe('501');
			expect(res.data.failure_message).toBe('Issuer unavailable');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('CAPTURED charge carries no failure_* fields', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'CH_OK', method: 'CHARGE' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'CH_OK',
					status: 'CAPTURED',
					response: { code: '000', message: 'Captured' },
					reference: { order: 'ORD-OK' },
				},
			});

			const res = await client.statusCheck(reqId, ord);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('captureOrAuthorize', () => {
		it('BENEFITS flow uses credential URL & SECRET_KEY, updates acquirer_transaction_id and redirects', async () => {
			const ord = { ...baseOrder, desc: 'BENIFITS', method: 'AUTHORIZE' };
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'TAP_TX_1',
					transaction: { url: 'https://tap.redirect/tx1' },
					reference: { order: 'ORD-1' },
					response: { code: '000' },
				},
			});

			const res = await client.captureOrAuthorize(reqId, ord, {}, {}, credential);
			expect(axios.post).toHaveBeenCalledWith(
				'https://benefits.tap.api/authorize',
				expect.any(Object),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Bearer ' + credential.SECRET_KEY),
					}),
					metadata: expect.objectContaining({ steps: Steps.createOrder }),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'TAP_TX_1' });
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.render_data.action_url).toBe('https://tap.redirect/tx1');
		});

		it('non-benefits flow uses order.acquirer_info URL & SECRET_KEY and token source', async () => {
			const ord = { ...baseOrder, desc: 'PAYMENT', method: 'CHARGE' };
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'TAP_TX_2',
					transaction: { url: 'https://tap.redirect/tx2' },
					reference: { order: 'O2' },
					response: { code: '000' },
				},
			});

			const res = await client.captureOrAuthorize(reqId, ord, {}, { token: 'tok_xyz' }, credential);
			expect(axios.post).toHaveBeenCalledWith(
				'https://merchant.tap.api/charges',
				expect.objectContaining({
					source: expect.objectContaining({ id: 'tok_xyz' }),
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Bearer sk_live_merchant'),
					}),
				})
			);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'TAP_TX_2' });
			expect(res.success).toBe(true);
		});

		it('returns failure on TAP error response and persists an ACQUIRER failure_reason', async () => {
			const ord = { ...baseOrder, desc: 'PAYMENT' };
			const err = new Error('Bad req');
			err.response = { data: { errors: [{ code: '2134', description: 'Invalid source' }] }, status: 400 };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.captureOrAuthorize(reqId, ord, {}, { token: 'bad' }, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Invalid source');
			expect(res.acquirer_down).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: ord._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '2134',
						message: 'Invalid source',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('DECLINED response persists an ACQUIRER failure_reason with step CREATE_ORDER', async () => {
			const ord = { ...baseOrder, desc: 'PAYMENT', method: 'CHARGE' };
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'TAP_TX_D',
					status: 'DECLINED',
					response: { code: '105', message: 'Insufficient funds' },
				},
			});

			const res = await client.captureOrAuthorize(reqId, ord, {}, { token: 'tok_d' }, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Insufficient funds');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: ord._id },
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

		it('DECLINED capture (method CAPTURED) uses step CAPTURE', async () => {
			const ord = { ...baseOrder, desc: 'PAYMENT', method: 'CAPTURED' };
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'TAP_TX_DC',
					status: 'DECLINED',
					response: { code: '106', message: 'Do not honour' },
				},
			});

			const res = await client.captureOrAuthorize(reqId, ord, {}, { token: 'tok_dc' }, credential);
			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: ord._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '106',
						step: 'CAPTURE',
					}),
				}
			);
		});

		it('network error persists an OUR_END failure_reason', async () => {
			const ord = { ...baseOrder, desc: 'PAYMENT', method: 'CHARGE' };
			const err = new Error('socket hang up');
			err.isAxiosError = true;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.captureOrAuthorize(reqId, ord, {}, { token: 'tok_n' }, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: ord._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						message: 'socket hang up',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('charge', () => {
		it('succeeds when captureOrAuthorize succeeds and updates acquirer_transaction_id', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'OLD' };
			jest.spyOn(client, 'captureOrAuthorize').mockResolvedValue({
				success: true,
				render_type: 'redirect',
				render_data: {
					form_fields: {
						id: 'NEWID',
						response: { code: '000' },
						reference: { order: 'ORD-OK' },
					},
				},
			});

			const res = await client.charge(reqId, ord, {});
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'NEWID' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('000');
			expect(res.data.payment_ref).toBe('NEWID');
			expect(res.data.payment_id).toBe('ORD-OK');
		});

		it('fails when captureOrAuthorize fails', async () => {
			const ord = { ...baseOrder };
			jest.spyOn(client, 'captureOrAuthorize').mockResolvedValue({ success: false, message: 'tap fail' });

			const res = await client.charge(reqId, ord, {});
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/tap fail/i);
		});
	});

	describe('refund', () => {
		it('returns success and maps response fields', async () => {
			const ord = { ...baseOrder, acquirer_transaction_id: 'TXREF-1' };
			const acq = { URL: 'https://merchant.tap.api' };

			axios.post.mockResolvedValueOnce({
				data: {
					id: 'RF_1',
					status: 'REFUNDED',
					response: { code: '201' },
					reference: { order: 'ORD-1' },
				},
			});

			const res = await client.refund(reqId, ord, acq, 5000);
			expect(axios.post).toHaveBeenCalledWith(
				'https://merchant.tap.api/refunds',
				expect.objectContaining({
					charge_id: 'TXREF-1',
					amount: 5000,
					currency: ord.curr_code,
					reason: 'refund',
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authorization: expect.stringContaining('Bearer ' + ord.acquirer_info.SECRET_KEY),
					}),
					metadata: expect.objectContaining({ steps: Steps.refundOrder }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('RF_1');
			expect(res.payment_id).toBe('ORD-1');
		});

		it('returns failure when errors array is present', async () => {
			axios.post.mockResolvedValueOnce({ data: { errors: ['err1'] } });
			const res = await client.refund(reqId, baseOrder, { URL: 'https://merchant.tap.api' }, 100);
			expect(res.success).toBe(false);
			expect(res.message).toEqual(['err1']);
		});

		it('handles thrown error', async () => {
			const err = new Error('Network error');
			axios.post.mockRejectedValueOnce(err);
			const res = await client.refund(reqId, baseOrder, { URL: 'https://merchant.tap.api' }, 100);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Network error');
		});
	});

	describe('webhook', () => {
		const mockFindOneLean = (doc) => {
			Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) });
		};

		it('maps code 000/00 → CAPTURED and updates order without failure_reason', async () => {
			const hook = {
				id: 'PAY_ID_1',
				response: { code: '000' },
				reference: { order: 'TXN-REF-1' },
				amount: 10,
			};
			Order.findOneAndUpdate.mockResolvedValue({});
			mockFindOneLean({ _id: 'ORD-OK', trans_id: 'TXN-REF-1' });

			const res = await client.webhook(hook);
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-REF-1' },
				{ status: 'CAPTURED', acquirer_transaction_id: 'PAY_ID_1' }
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('000');
			expect(res.pay_id).toBe('PAY_ID_1');
		});

		it('maps code 200 → PENDING', async () => {
			const hook = {
				id: 'PAY_ID_2',
				response: { code: '200' },
				reference: { order: 'TXN-REF-2' },
				amount: 99,
			};
			Order.findOneAndUpdate.mockResolvedValue({});
			mockFindOneLean({ _id: 'ORD-PEN', trans_id: 'TXN-REF-2' });

			const res = await client.webhook(hook);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('200');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-REF-2' },
				{ status: 'PENDING', acquirer_transaction_id: 'PAY_ID_2' }
			);
		});

		it('maps other codes → FAIL and persists an ACQUIRER failure_reason with step WEBHOOK', async () => {
			const hook = {
				id: 'PAY_ID_3',
				status: 'DECLINED',
				response: { code: '402', message: 'Declined by issuer' },
				reference: { order: 'TXN-REF-3' },
				amount: 1,
			};
			Order.findOneAndUpdate.mockResolvedValue({});
			mockFindOneLean({ _id: 'ORD-FAIL', trans_id: 'TXN-REF-3' });

			const res = await client.webhook(hook);
			expect(res.success).toBe(true);
			// status_code in response payload is the raw code; status string applied to DB is 'FAIL'
			expect(res.status_code).toBe('402');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-REF-3' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '402',
						message: 'Declined by issuer',
						step: 'WEBHOOK',
					}),
				})
			);
		});

		it('CANCELLED failed webhook persists a USER failure_reason', async () => {
			const hook = {
				id: 'PAY_ID_5',
				status: 'CANCELLED',
				response: { code: '331', message: 'Charge cancelled by customer' },
				reference: { order: 'TXN-REF-5' },
				amount: 2,
			};
			Order.findOneAndUpdate.mockResolvedValue({});
			mockFindOneLean({ _id: 'ORD-CAN', trans_id: 'TXN-REF-5' });

			const res = await client.webhook(hook);
			expect(res.success).toBe(true);
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-REF-5' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'USER',
						code: '331',
						message: 'Charge cancelled by customer',
						step: 'WEBHOOK',
					}),
				})
			);
		});

		it('handles DB errors', async () => {
			const hook = {
				id: 'PAY_ID_4',
				response: { code: '000' },
				reference: { order: 'TXN-ERR' },
				amount: 5,
			};
			Order.findOneAndUpdate.mockRejectedValueOnce(new Error('DB down'));

			const res = await client.webhook(hook);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/DB down|failed/i);
		});
	});
});
