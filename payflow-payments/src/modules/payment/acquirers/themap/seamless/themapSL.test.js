const { ThemapSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('ThemapSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-MAP-SL-1';

	const credential = {
		key: 'MAP_KEY_1',
		'Terminal password': 'TERM_PWD', //NOSONAR
		'Server URL': 'https://map.example.com/api/',
	};

	const orderBase = {
		_id: 'OID-1',
		trans_id: 'TXN-001',
		amount: 123.45, // amount is used as-is by helpers (they multiply by 100 where needed)
		customer_email: 'user@example.com',
		payment_method_details: {
			card_details: {
				card_number: '4111111111111111',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'Ada L',
			},
		},
		acquirer_info: {
			key: 'MAP_KEY_1',
			'Server URL': 'https://map.example.com/api/',
		},
	};

	beforeEach(() => {
		client = new ThemapSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('POST_FORM path → returns REDIRECT with order form', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			// BlockPayment (first axios.post call inside createTranst)
			axios.post.mockResolvedValueOnce({ data: { Success: true } });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: orderBase._id }, { acquirer_transaction_id: orderBase._id });

			expect(axios.post).toHaveBeenCalledWith(
				credential['Server URL'] + 'Block',
				expect.any(Object),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.blockPayment }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT); // because type === 'POST_FORM'
			expect(res.type).toBe('POST_FORM');
			expect(res.form).toEqual(orderBase);
			expect(res.method).toBe('post');
		});

		it('3DS v1 path → returns RENDER with POST_FORM_3DS and HTML form', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			// BlockPayment result triggering 3DS v1
			axios.post
				.mockResolvedValueOnce({
					data: {
						Success: true,
						Is3DSVer1: true,
						ACSUrl: 'https://acs.example.com/v1',
						PaReq: 'pareq-abc',
						ThreeDSKey: '3dkey-xyz',
					},
				})
				// Threedscall → returns text/html (so code echoes the html)
				.mockResolvedValueOnce({
					headers: { 'content-type': 'text/html' },
					data: '<form id="3ds-v1">...</form>',
				});

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER); // not 'POST_FORM'
			expect(res.type).toBe('POST_FORM_3DS');
			expect(res.action_url).toContain('<form');
			expect(res.form).toContain('<form');
		});

		it('3DS v2 path → returns RENDER with POST_FORM_3DSV2 and method URL data', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			// BlockPayment result triggering 3DS v2
			axios.post.mockResolvedValueOnce({
				data: {
					Success: true,
					Is3DSVer2: true,
					ThreedsMethodURL: 'https://acs.example.com/v2/method',
					ThreedsMethodURLData: 'DATA-123',
				},
			});

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.type).toBe('POST_FORM_3DSV2');
			expect(res.action_url).toBe('https://acs.example.com/v2/method');
			expect(res.form).toEqual({ ThreedsMethodURLData: 'DATA-123' });
		});

		it('Block failure → returns RENDER with empty action_url/form', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			axios.post.mockResolvedValueOnce({ data: { Success: false } });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(res.success).toBe(true); // createOrder always returns success:true
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.type).toBeUndefined();
			expect(res.action_url).toBe('');
			expect(res.form).toBe('');
		});

		it('Block failure without acquirer error body → persists OUR_END failure_reason and carries flat fields', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			axios.post.mockResolvedValueOnce({ data: { Success: false } });

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				})
			);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('Block decline with acquirer error body → persists ACQUIRER failure_reason and carries flat fields', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			axios.post.mockResolvedValueOnce({
				data: { Success: false, ErrCode: 'INSUFFICIENT_FUNDS', ErrorDescription: 'Insufficient funds on card' },
			});

			const res = await client.createOrder(reqId, orderBase, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INSUFFICIENT_FUNDS',
						message: 'Insufficient funds on card',
						step: 'CREATE_ORDER',
					}),
				})
			);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('INSUFFICIENT_FUNDS');
			expect(res.failure_message).toBe('Insufficient funds on card');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('no 3DS → maps getState response to data and returns REDIRECT', async () => {
			// paymentStatus (first call)
			axios.post.mockResolvedValueOnce({
				data: { State: 'Charged', OrderId: 'ORD-1', MerchantOrderId: 'ORD-1', Amount: 9999 },
			});

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info);

			expect(axios.post).toHaveBeenCalledWith(
				orderBase.acquirer_info['Server URL'] + 'getState',
				expect.any(String),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.data.status_code).toBe('Charged');
			expect(res.data.acquirer_transaction_id).toBe('ORD-1');
			expect(res.data.payment_type).toBe('CARD');
		});

		it('3DS v2 challenge (responseCode=202) → returns ACS3DSAuth with HTML', async () => {
			// paymentStatus (initial call; value unused after early return)
			axios.post
				.mockResolvedValueOnce({ data: { State: 'Authorized', OrderId: 'O-X' } })
				// BlockThreeDs (Block3DS)
				.mockResolvedValueOnce({
					data: {
						ACSUrl: 'https://acs.example.com/v2',
						CReq: 'CREQ-abc',
					},
				})
				// ACSUrl posts HTML
				.mockResolvedValueOnce({
					headers: { 'content-type': 'text/html' },
					data: '<html>ACS CHALLENGE</html>',
				});

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info, { body: { responseCode: 202 } });

			expect(res.status).toBe(true);
			expect(res.type).toBe('ACS3DSAuth');
			expect(res.html).toContain('ACS CHALLENGE');
		});

		it('3DS v1 (PaRes) → finalCharge success path maps final getState', async () => {
			// 1) paymentStatus (initial)
			axios.post
				.mockResolvedValueOnce({ data: { State: 'Authorized', OrderId: 'O1' } })
				// 2) BlockThreeDs (version1)
				.mockResolvedValueOnce({ data: { Success: true } })
				// 3) chargePayment (Charge)
				.mockResolvedValueOnce({ data: { Success: true } })
				// 4) paymentStatus (after charge)
				.mockResolvedValueOnce({ data: { State: 'Paid', OrderId: 'O-FINAL', MerchantOrderId: 'O-FINAL' } });

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info, { body: { PaRes: 'pares-xyz' } });

			// chargePayment was called
			expect(axios.post).toHaveBeenNthCalledWith(
				3,
				orderBase.acquirer_info['Server URL'] + 'Charge',
				expect.any(Object),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.charge }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Paid');
			expect(res.data.acquirer_transaction_id).toBe('O-FINAL');
		});

		it('cres path → finalCharge success', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { State: 'Authorized', OrderId: 'O1' } }) // paymentStatus
				.mockResolvedValueOnce({ data: { Success: true } }) // BlockThreeDs (cres)
				.mockResolvedValueOnce({ data: { Success: true } }) // Charge
				.mockResolvedValueOnce({ data: { State: 'Paid', OrderId: 'O-F2', MerchantOrderId: 'O-F2' } }); // paymentStatus

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info, { body: { cres: 'CRES-123' } });

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Paid');
			expect(res.data.acquirer_transaction_id).toBe('O-F2');
		});

		it('success state emits no failure fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: { State: 'Charged', OrderId: 'ORD-OK', Amount: 100 },
			});

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info);

			expect(res.data.status_code).toBe('Charged');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('State=Rejected (no 3DS callback) → ACQUIRER failure fields with AUTHORIZATION step', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					State: 'Rejected',
					ErrCode: 'ISSUER_DECLINED',
					ErrorDescription: 'Do not honour',
					OrderId: 'ORD-RJ',
					Amount: 100,
				},
			});

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Rejected'); // status mapping unchanged
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('ISSUER_DECLINED');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('State=Cancelled → USER failure source', async () => {
			axios.post.mockResolvedValueOnce({
				data: { State: 'Cancelled', ErrorDescription: 'Cancelled by customer', OrderId: 'ORD-CN' },
			});

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Cancelled by customer');
		});

		it('Rejected after 3DS callback (PaRes) → failure_step 3DS', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { State: 'Authorized', OrderId: 'O1' } }) // paymentStatus
				.mockResolvedValueOnce({ data: { Success: true } }) // BlockThreeDs (version1)
				.mockResolvedValueOnce({ data: { Success: true } }) // Charge
				.mockResolvedValueOnce({
					data: { State: 'Rejected', ErrCode: 'AUTH_FAIL', ErrorDescription: 'Authentication failed', OrderId: 'O-3DS' },
				}); // paymentStatus (after charge)

			const res = await client.statusCheck(reqId, orderBase, orderBase.acquirer_info, { body: { PaRes: 'pares-xyz' } });

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Rejected');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('AUTH_FAIL');
			expect(res.data.failure_message).toBe('Authentication failed');
			expect(res.data.failure_step).toBe('3DS');
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		it('full refund → REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({ data: { Success: true, OrderId: 'RF-1' } });

			const res = await client.refund(reqId, { ...orderBase, trans_id: 'TXN-RF' }, credential, orderBase.amount);
			expect(axios.post).toHaveBeenCalledWith(
				orderBase.acquirer_info['Server URL'] + 'Refund',
				expect.objectContaining({
					key: orderBase.acquirer_info.key,
					map_order_id: orderBase.acquirer_transaction_id,
					amount: orderBase.amount,
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.refund }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.payment_ref).toBe('RF-1');
			expect(res.payment_id).toBe('TXN-RF');
		});

		it('partial refund → PARTIAL_REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({ data: { Success: true, OrderId: 'RF-2' } });

			const res = await client.refund(reqId, orderBase, credential, 10);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('PARTIAL_REFUNDED');
			expect(res.payment_ref).toBe('RF-2');
		});

		it('refund failed → REFUND_FAILED (success true)', async () => {
			axios.post.mockResolvedValueOnce({ data: { Success: false, OrderId: 'RF-FAIL' } });

			const res = await client.refund(reqId, orderBase, credential, 10);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.payment_ref).toBe('RF-FAIL');
		});

		it('axios error → status:false', async () => {
			axios.post.mockRejectedValueOnce(new Error('timeout'));
			const res = await client.refund(reqId, orderBase, credential, 10);
			expect(res.status).toBe(false);
		});
	});

	// ---------- webhook ----------
	describe('webhook', () => {
		it('State=Charged → CAPTURED (find & update)', async () => {
			const req = { body: { State: 'Charged', OriginalOrderId: 'TXN-1', Amount: 50, RRN: 'RRN-1' } };
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-OK', trans_id: 'TXN-1', status: 'CAPTURED' });

			const res = await client.webhook(req);
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith({ trans_id: 'TXN-1' }, { status: 'CAPTURED' });
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN-1');
			expect(res.pay_id).toBe('RRN-1');
		});

		it('State=Rejected → FAIL', async () => {
			const req = { body: { State: 'Rejected', OriginalOrderId: 'TXN-2' } };
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-2', trans_id: 'TXN-2', status: 'FAIL' });

			const res = await client.webhook(req);
			expect(res.status_code).toBe('FAIL');
		});

		it('State=Rejected → writes ACQUIRER failure_reason with WEBHOOK step', async () => {
			const req = {
				body: {
					State: 'Rejected',
					OriginalOrderId: 'TXN-2',
					ErrCode: 'ISSUER_DECLINED',
					ErrorDescription: 'Do not honour',
				},
			};
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-2', trans_id: 'TXN-2', status: 'FAIL' });

			const res = await client.webhook(req);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-2' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'ISSUER_DECLINED',
						message: 'Do not honour',
						step: 'WEBHOOK',
					}),
				})
			);
			expect(res.status_code).toBe('FAIL');
		});

		it('State=other → PENDING', async () => {
			const req = { body: { State: 'Authorized', OriginalOrderId: 'TXN-3' } };
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'OID-3', trans_id: 'TXN-3', status: 'PENDING' });

			const res = await client.webhook(req);
			expect(res.status_code).toBe('PENDING');
		});

		it('Notification=Refund → returns status false', async () => {
			const req = { body: { Notification: 'Refund' } };
			const res = await client.webhook(req);
			expect(res.status).toBe(false);
		});

		it('DB error → status false', async () => {
			const req = { body: { State: 'Paid', OriginalOrderId: 'TXN-ERR' } };
			Order.findOneAndUpdate.mockRejectedValueOnce(new Error('DB fail'));
			const res = await client.webhook(req);
			expect(res.status).toBe(false);
		});
	});
});
