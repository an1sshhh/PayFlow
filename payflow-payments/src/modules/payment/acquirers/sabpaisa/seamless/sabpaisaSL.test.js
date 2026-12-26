const { SabpaisaSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
const stripZW = (s) => s.replace(/\u200B/g, '');

describe('SabpaisaSeamlessClient (SL)', () => {
	let client;

	const reqId = 'REQ-SP-1';
	const credential = {
		Authentication_Key: 'SECRETKEY',
		Client_Code: 'CLIENT01',
		Username: 'sabuser',
		Password: 'sabpass',
		URL: 'https://secure.sabpaisa.in/pay',
		status_check_url: 'https://secure.sabpaisa.in/status',
	};

	const order = {
		_id: 'OID123',
		trans_id: 'TXN999',
		amount: 123.45,
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		customer_email: 'ada@example.com',
		customer_mobile: '9999999999',
		payment_method_details: 'UPI',
		acquirer_transaction_id: 'ACQ-1',
	};

	beforeEach(() => {
		client = new SabpaisaSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('returns redirect with Sabpaisa URL when built successfully', async () => {
			jest.spyOn(client, 'checksum').mockReturnValue('CHK123BASE64');

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe('redirect');

			const url = stripZW(res.action_url); // <— normalize

			expect(url).toMatch(/^https:\/\/secure\.sabpaisa\.in\/pay\?/);
			expect(url).toContain(`clientName=${credential.Client_Code}`);
			expect(url).toContain(`usern=${credential.Username}`);
			expect(url).toContain(`pass=${credential.Password}`);
			expect(url).toContain(`amt=${Number(order.amount)}`);
			expect(url).toContain(`txnId=${order.trans_id}`);
			expect(url).toContain(`firstName=${order.customer_first_name}`);
			expect(url).toContain(`lstName=${order.customer_last_name}`);

			// The implementation keeps raw email (no encodeURIComponent) — assert accordingly
			expect(url).toContain(`Email=${order.customer_email}`);

			expect(url).toContain('checkSum=CHK123BASE64');
			expect(url).not.toContain('+'); // the code replaces '+' with '%2B'
			expect(url).toMatch(/\/core\/payment\/response\/OID123/);
		});

		it('returns error render when an exception occurs while building URL', async () => {
			// Force checksum to throw -> triggers catch path
			jest.spyOn(client, 'checksum').mockImplementation(() => {
				throw new Error('boom');
			});

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.status).toBe(false);
			expect(res.type).toBe('render');
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.message).toMatch(/Sabpaisa payment failed|boom/);
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('returns normalized payment data on success', async () => {
			axios.get.mockResolvedValue({
				data: {
					sabPaisaRespCode: 'SUCCESS',
					clientTxnId: 'TXN999',
					paymentMode: 'UPI',
					txnId: 'SAB-TRX-001',
					status: 'Payment Successful',
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(axios.get).toHaveBeenCalledTimes(1);
			const calledUrl = axios.get.mock.calls[0][0];
			expect(calledUrl).toBe(
				`${credential.status_check_url}?clientCode=${credential.Client_Code}&clientXtnId=${order.trans_id}&resultType=json`
			);

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'SUCCESS',
					payment_ref: 'TXN999',
					payment_type: 'UPI',
					payment_id: 'SAB-TRX-001',
					message: 'Payment Successful',
					acquirer_transaction_id: 'SAB-TRX-001',
					raw_response: expect.any(Object),
				})
			);
		});

		it('returns structured error on failure', async () => {
			const err = new Error('Nope');
			err.response = { data: { message: 'Bad request' } };
			axios.get.mockRejectedValue(err);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'STATUS_CHECK_ERROR',
					message: 'Bad request',
					acquirer_transaction_id: order.acquirer_transaction_id,
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: order.trans_id,
					raw_response: expect.any(Object),
				})
			);
		});
	});

	// ---------- webhook ----------
	describe('webhook', () => {
		it('updates order and returns success for SUCCESS code', async () => {
			const webhookData = {
				clientTxnId: 'TXN999',
				sabPaisaRespCode: 'SUCCESS',
				txnId: 'SAB-TRX-001',
				amount: '123.45',
			};

			const updated = { trans_id: 'TXN999', status: '0000', acquirer_transaction_id: 'SAB-TRX-001' };
			Order.findOneAndUpdate.mockResolvedValue(updated);

			const res = await client.webhook(webhookData);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN999' },
				{
					$set: {
						status: '0000',
						acquirer_transaction_id: 'SAB-TRX-001',
					},
				},
				{ new: true, lean: true }
			);

			expect(res.status).toBe(true);
			expect(res.order).toEqual(updated);
			expect(res.status_code).toBe('0000'); // SUCCESS -> 0000
			expect(res.transaction_id).toBe('TXN999');
			expect(res.pay_id).toBe('SAB-TRX-001');
			expect(res.acqName).toBe('SABPAISA_SL');
		});

		it('returns not found when Order update yields null', async () => {
			const webhookData = {
				clientTxnId: 'MISSING',
				sabPaisaRespCode: '0001', // pending maps to PENDING
				txnId: 'SAB-TRX-XYZ',
				amount: '10',
			};

			Order.findOneAndUpdate.mockResolvedValue(null);

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Order not found/);
			expect(res.status_code).toBe('PENDING');
			expect(res.acqName).toBe('SABPAISA_SL');
			expect(res.pay_id).toBe('SAB-TRX-XYZ');
		});

		it('handles DB error path and returns error payload', async () => {
			const webhookData = {
				clientTxnId: 'TXN999',
				sabPaisaRespCode: 'FAIL',
				txnId: 'SAB-TRX-ERR',
				amount: '0',
			};

			Order.findOneAndUpdate.mockRejectedValue(new Error('DB is down'));

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(false);
			expect(res.message).toBe('Error processing Sabpaisa webhook');
			expect(res.error).toMatch(/DB is down/);
			expect(res.acqName).toBe('SABPAISA_SL');
		});
	});

	// ---------- failure classification (failure_reason) ----------
	describe('failure classification', () => {
		it('adds ACQUIRER failure fields with bank message on FAILED status in statusCheck', async () => {
			axios.get.mockResolvedValue({
				data: {
					sabPaisaRespCode: 'FAILED',
					status: 'FAILED',
					bankErrorCode: '05',
					bankMessage: 'Do not honour',
					clientTxnId: 'TXN999',
					paymentMode: 'CARD',
					txnId: 'SAB-TRX-002',
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies ABORTED as USER in statusCheck', async () => {
			axios.get.mockResolvedValue({
				data: {
					sabPaisaRespCode: 'ABORTED',
					status: 'ABORTED',
					sabpaisaMessage: 'Transaction aborted by user',
					clientTxnId: 'TXN999',
					txnId: 'SAB-TRX-003',
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Transaction aborted by user');
		});

		it("sets step '3DS' for authentication-related declines in statusCheck", async () => {
			axios.get.mockResolvedValue({
				data: {
					sabPaisaRespCode: 'FAILED',
					status: 'FAILED',
					bankErrorCode: '83',
					bankMessage: 'OTP authentication failed',
					clientTxnId: 'TXN999',
					txnId: 'SAB-TRX-004',
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_step).toBe('3DS');
		});

		it('emits no failure fields on SUCCESS in statusCheck', async () => {
			axios.get.mockResolvedValue({
				data: {
					sabPaisaRespCode: 'SUCCESS',
					status: 'Payment Successful',
					clientTxnId: 'TXN999',
					txnId: 'SAB-TRX-005',
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('persists OUR_END failure_reason and returns flat fields on createOrder exception', async () => {
			jest.spyOn(client, 'checksum').mockImplementation(() => {
				throw new Error('boom');
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('boom');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'boom',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('writes failure_reason in webhook $set for FAILED payments', async () => {
			const webhookData = {
				clientTxnId: 'TXN999',
				sabPaisaRespCode: 'FAILED',
				status: 'FAILED',
				bankErrorCode: '05',
				bankMessage: 'Do not honour',
				txnId: 'SAB-TRX-006',
				amount: '10',
			};
			Order.findOneAndUpdate.mockResolvedValue({ trans_id: 'TXN999', status: 'FAIL' });

			const res = await client.webhook(webhookData);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN999' },
				{
					$set: {
						status: 'FAIL',
						acquirer_transaction_id: 'SAB-TRX-006',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: '05',
							message: 'Do not honour',
							step: 'AUTHORIZATION',
						}),
					},
				},
				{ new: true, lean: true }
			);
		});
	});

	// ---------- checksum helper ----------
	describe('checksum', () => {
		it('generates correct HMAC-SHA256 base64', () => {
			const crypto = require('crypto');
			const secret = 'MYSECRET';
			const data = 'payload-ä✓';

			const expected = crypto.createHmac('sha256', secret).update(data).digest('base64');
			const actual = client.checksum(secret, data);
			expect(actual).toBe(expected);
		});
	});
});
