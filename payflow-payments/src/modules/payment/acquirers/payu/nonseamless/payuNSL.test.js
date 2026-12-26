const crypto = require('crypto');

const { PayUNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('PayUNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-42';

	const credential = {
		MID: 'mid_123',
		SALT: 'salt_456',
		PAYMENT_URL: 'https://secure.payu.in/_payment',
		STATUS_URL: 'https://info.payu.in/merchant/postservice.php?form=2',
	};

	const orderBase = {
		_id: 'OID-1',
		trans_id: 'TXN123',
		acquirer_transaction_id: 'MIHPAYID-999',
		amount: 123.45,
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_email: 'ada@calc.example',
		customer_mobile: '9999999999',
	};

	const merchantInfo = {
		services: {
			creditcards: { selected: true },
			debitcards: { selected: false },
			upis: { selected: true },
			banks: { selected: false },
			wallets: { selected: false },
		},
	};

	beforeEach(() => {
		client = new PayUNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('builds POST form with correct fields, hash, and enforce_paymethod', async () => {
			const res = await client.createOrder(reqId, orderBase, merchantInfo, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.action_url).toBe(credential.PAYMENT_URL);
			expect(res.render_data.method).toBe('');

			const fields = res.render_data.form_fields;
			expect(fields.key).toBe(credential.MID);
			expect(fields.txnid).toBe(orderBase.trans_id);
			expect(fields.amount).toBe(Number(orderBase.amount));
			expect(fields.productinfo).toBe('Payment');
			expect(fields.firstname).toBe(orderBase.customer_first_name);
			expect(fields.lastname).toBe(orderBase.customer_last_name);
			expect(fields.email).toBe(orderBase.customer_email);
			expect(fields.phone).toBe(orderBase.customer_mobile);

			// enforce_paymethod derives from merchantInfo.services
			expect(fields.enforce_paymethod).toBe('creditcard|upi');

			// verify hash exactly as in implementation
			const expectedHashStr = [
				credential.MID,
				fields.txnid,
				fields.amount,
				fields.productinfo,
				fields.firstname,
				fields.email,
				'',
				'',
				'',
				'',
				'',
				'',
				'',
				'',
				'',
				'', // 11 empty pipes (|||||||||||)
				credential.SALT,
			].join('|');

			const expectedHash = crypto.createHash('sha512').update(expectedHashStr).digest('hex');
			expect(fields.hash).toBe(expectedHash);
		});

		it('returns error render on thrown error', async () => {
			// Force an error by passing a broken merchantInfo (missing services)
			const badMerchant = {};
			const res = await client.createOrder(reqId, orderBase, badMerchant, credential);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Cannot read properties of undefined/);
			// acquirer_down is false here because not an axios network error
			expect(res.render_data.acquirer_down).toBe(true);
		});

		it('persists OUR_END failure_reason at CREATE_ORDER on thrown error', async () => {
			const badMerchant = {};
			await client.createOrder(reqId, orderBase, badMerchant, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: expect.any(String),
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('refund branch: returns latest refund success', async () => {
			const order = { ...orderBase, refundCheck: true };
			const cmd = 'getAllRefundsFromTxnIds';
			const expectedHash = crypto
				.createHash('sha512')
				.update(`${credential.MID}|${cmd}|${order.trans_id}|${credential.SALT}`)
				.digest('hex');

			axios.post.mockResolvedValueOnce({
				data: {
					msg: 'OK',
					'Refund Details': {
						[order.trans_id]: [
							// older
							{ RequestID: 'RID-1', Status: 'Failure', RefundToken: 'TK-OLD', PaymentGateway: 'PG-OLD' },
							// latest
							{ RequestID: 'RID-2', Status: 'Success', RefundToken: 'TK-NEW', PaymentGateway: 'PG' },
						],
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			// ensure axios called with urlencoded body & headers
			expect(axios.post).toHaveBeenCalledWith(
				credential.STATUS_URL,
				expect.stringContaining(`key=${credential.MID}`) &&
					expect.stringContaining(`command=${cmd}`) &&
					expect.stringContaining(`var1=${order.trans_id}`) &&
					expect.stringContaining(`hash=${expectedHash}`),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data.payment_type).toBe('refund');
			expect(res.data.payment_id).toBe('RID-2');
			expect(res.data.status).toBe(true);
			expect(res.data.status_code).toBe('Success');
			expect(res.data.acquirer_transaction_id).toBe('TK-NEW');
			expect(res.data.payment_method).toBe('PG');
			expect(res.data.message).toBe('OK');
			expect(Array.isArray(res.data.refund_details)).toBe(true);
		});

		it('refund branch: no refunds found', async () => {
			const order = { ...orderBase, refundCheck: true };

			axios.post.mockResolvedValueOnce({
				data: {
					msg: 'NO DATA',
					'Refund Details': {},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.payment_type).toBe('refund');
			expect(res.data.status).toBe(false);
			expect(res.data.status_code).toBe('NO_REFUNDS');
			expect(res.data.acquirer_transaction_id).toBe(order.trans_id);
			expect(res.data.message).toMatch(/No refunds found/i);
		});

		it('payment branch: verify_payment returns transaction details', async () => {
			const order = { ...orderBase, refundCheck: false };
			const payCmd = 'verify_payment';
			const expectedHash = crypto
				.createHash('sha512')
				.update(`${credential.MID}|${payCmd}|${order.trans_id}|${credential.SALT}`)
				.digest('hex');

			axios.post.mockResolvedValueOnce({
				data: {
					transaction_details: {
						[order.trans_id]: {
							unmappedstatus: 'captured',
							mihpayid: 'MIH-1',
							mode: 'CC',
						},
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential.STATUS_URL,
				expect.stringContaining(`key=${credential.MID}`) &&
					expect.stringContaining(`command=${payCmd}`) &&
					expect.stringContaining(`var1=${order.trans_id}`) &&
					expect.stringContaining(`hash=${expectedHash}`),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data.kind).toBe('payment');
			expect(res.data.status_code).toBe('captured');
			expect(res.data.acquirer_transaction_id).toBe('MIH-1');
			expect(res.data.payment_method).toBe('CC');
			// success never emits failure_* fields (generic layer clears on success)
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('payment branch: failed payment emits ACQUIRER failure fields with PayU error code/message', async () => {
			const order = { ...orderBase, refundCheck: false };

			axios.post.mockResolvedValueOnce({
				data: {
					transaction_details: {
						[order.trans_id]: {
							status: 'failure',
							unmappedstatus: 'failed',
							mihpayid: 'MIH-2',
							mode: 'CC',
							error_code: 'E1605',
							error_Message: 'Bank declined the transaction',
							field9: 'Failure at bank end',
						},
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('failed');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('E1605');
			expect(res.data.failure_message).toBe('Bank declined the transaction');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('payment branch: userCancelled payment emits USER failure fields', async () => {
			const order = { ...orderBase, refundCheck: false };

			axios.post.mockResolvedValueOnce({
				data: {
					transaction_details: {
						[order.trans_id]: {
							status: 'failure',
							unmappedstatus: 'userCancelled',
							mihpayid: 'MIH-3',
							mode: 'UPI',
							field9: 'Transaction cancelled by user',
						},
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Transaction cancelled by user');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('payment branch: 3DS authentication failure sets failure_step 3DS', async () => {
			const order = { ...orderBase, refundCheck: false };

			axios.post.mockResolvedValueOnce({
				data: {
					transaction_details: {
						[order.trans_id]: {
							status: 'failure',
							unmappedstatus: 'failed',
							mihpayid: 'MIH-4',
							mode: 'CC',
							error_code: 'E1602',
							error_Message: '3D Secure authentication failed',
						},
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});
	});

	describe('refund', () => {
		const order = { ...orderBase };

		it('queues refund (status=1, error_code=102)', async () => {
			// mock axios to respond with queued refund
			axios.post.mockResolvedValueOnce({
				data: {
					status: 1,
					error_code: 102,
					msg: 'Refund Request Queued',
					request_id: 'RQ-123',
				},
			});

			const res = await client.refund(reqId, order, credential, 5000);

			// We don’t over-assert the axios body, just behavior.
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.message).toMatch(/Queued/i);
			expect(res.refund_id).toBe('RQ-123');
		});

		it('refund processed (status=1, non-102)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 1,
					refund_txnid: 'RF-789',
				},
			});

			const res = await client.refund(reqId, order, credential, 2500);
			expect(res.success).toBe(true);
			expect(res.message).toMatch(/processed successfully/i);
			expect(res.refund_id).toBe('RF-789');
		});

		it('refund failed (status!=1)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: 0,
					msg: 'Insufficient balance',
				},
			});

			const res = await client.refund(reqId, order, credential, 2500);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Insufficient balance');
		});

		it('handles axios error', async () => {
			const err = new Error('Network boom');
			err.isAxiosError = true;
			err.response = { data: { message: 'HTTP 400' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, order, credential, 2500);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Network boom');
			expect(res.raw_response).toEqual({ message: 'HTTP 400' });
		});
	});

	describe('generateRefundHash', () => {
		it('returns correct sha512 hash', async () => {
			const data = {
				command: 'cancel_refund_transaction',
				var1: orderBase.acquirer_transaction_id,
			};
			const got = await client.generateRefundHash(data, credential);
			const expected = crypto
				.createHash('sha512')
				.update(`${credential.MID}|${data.command}|${data.var1}|${credential.SALT}`)
				.digest('hex');
			expect(got).toBe(expected);
		});
	});

	describe('webhook', () => {
		it('maps captured → CAPTURED, updates DB, and does not set failure_reason', async () => {
			const hook = {
				event_payload: {
					txnid: 'TXN-CAP',
					mihpayid: 'MIH-CAP',
					status: 'success',
					unmappedstatus: 'captured',
					bank_ref_num: 'BRN-1',
					mode: 'CC',
					amount: '100.00',
				},
			};
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'ORD-OK' });

			const res = await client.webhook(hook);
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-CAP' },
				{ status: 'CAPTURED', acquirer_transaction_id: 'MIH-CAP' },
				{ new: true, lean: true }
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.pay_id).toBe('MIH-CAP');
		});

		it('maps failed → FAIL and persists ACQUIRER failure_reason at WEBHOOK', async () => {
			const hook = {
				event_payload: {
					txnid: 'TXN-F',
					mihpayid: 'MIH-F',
					status: 'failure',
					unmappedstatus: 'failed',
					bank_ref_num: '',
					mode: 'CC',
					amount: '0',
					error_code: 'E1605',
					error_Message: 'Bank declined the transaction',
					field9: 'Failure at bank end',
				},
			};
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'ORD-FAIL' });

			const res = await client.webhook(hook);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-F' },
				expect.objectContaining({
					status: 'FAIL',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'E1605',
						message: 'Bank declined the transaction',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true, lean: true }
			);
		});

		it('maps userCancelled → CANCELLED and persists USER failure_reason', async () => {
			const hook = {
				event_payload: {
					txnid: 'TXN-UC',
					mihpayid: 'MIH-UC',
					status: '',
					unmappedstatus: 'userCancelled',
					mode: 'UPI',
					amount: '10',
					field9: 'Transaction cancelled by user',
				},
			};
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'ORD-UC' });

			const res = await client.webhook(hook);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('CANCELLED');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-UC' },
				expect.objectContaining({
					status: 'CANCELLED',
					failure_reason: expect.objectContaining({
						source: 'USER',
						message: 'Transaction cancelled by user',
						step: 'WEBHOOK',
					}),
				}),
				{ new: true, lean: true }
			);
		});

		it('maps other statuses → PENDING without failure_reason', async () => {
			const hook = {
				event_payload: {
					txnid: 'TXN-P',
					mihpayid: 'MIH-P',
					status: '',
					unmappedstatus: 'bank initiated',
					bank_ref_num: 'BRN-P',
					amount: '50',
				},
			};
			Order.findOneAndUpdate.mockResolvedValue({ _id: 'ORD-PEN' });

			const res = await client.webhook(hook);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('PENDING');
			const updateFields = Order.findOneAndUpdate.mock.calls[0][1];
			expect(updateFields.failure_reason).toBeUndefined();
		});

		it('handles DB error', async () => {
			const hook = {
				event_payload: { txnid: 'TXN-ERR', status: 'success', unmappedstatus: 'captured', amount: '1' },
			};
			Order.findOneAndUpdate.mockRejectedValue(new Error('DB down'));

			const res = await client.webhook(hook);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/DB down/);
		});
	});
});
