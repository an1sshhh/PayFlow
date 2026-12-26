const crypto = require('crypto');

const { WorldlineNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

// Stub convertRefundAmount (identity) so tests don't depend on external util behavior
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: (amt) => amt,
}));

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('WorldlineNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-WL-1';

	const credential = {
		'Merchant Code': 'MRCODE123',
		'Encryption Key': 'ENCKEY456',
		PAYMENT_URL: 'https://wl.hosted/page',
		STATUS_URL: 'https://wl.api/status',
	};

	const orderBase = {
		_id: 'OID-123',
		trans_id: 'TXN-001',
		amount: 123.45,
		curr_code: 'inr',
		desc: 'Test payment',
		customer_email: 'user@example.com',
		customer_mobile: '9999999999',
		createdAt: '2025-08-09T10:00:00.000Z',
	};

	beforeEach(() => {
		client = new WorldlineNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ---------- createOrder ----------
	describe('createOrder', () => {
		it('fails when required order fields are missing', async () => {
			const res = await client.createOrder(reqId, {}, {}, credential);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/Missing required order fields/);
		});

		it('fails when required credentials are missing', async () => {
			const badCred = { 'Merchant Code': '', 'Encryption Key': '' };
			const res = await client.createOrder(reqId, orderBase, {}, badCred);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/Missing required credentials/);
		});

		it('builds token, updates order, and returns render payload', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			const res = await client.createOrder(reqId, orderBase, {}, credential);

			// Compute expected token based on implementation
			const tokenStr =
				credential['Merchant Code'] +
				'|' +
				orderBase.trans_id +
				'|' +
				orderBase.amount * 100 +
				'|||' +
				orderBase.customer_mobile +
				'|' +
				orderBase.customer_email +
				'||||||||||' +
				credential['Encryption Key'];
			const expectedToken = crypto.createHash('sha256').update(tokenStr).digest('hex');

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{ acquirer_transaction_id: expectedToken, temp_order_id: expectedToken }
			);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.view_name).toBe('process_nonseamless_form_worldline');

			const f = res.render_data.form_fields;
			expect(f._id).toBe(orderBase._id.toString());
			expect(f.merchantIdentifier).toBe(credential['Merchant Code']);
			expect(f.token).toBe(expectedToken);
			expect(f.txnId).toBe(orderBase.trans_id);
			expect(f.amount).toBe(Number(orderBase.amount) * 100);
			expect(f.currency).toBe('INR'); // uppercased
			expect(f.customerEmail).toBe(orderBase.customer_email);
			expect(f.customerMobile).toBe(orderBase.customer_mobile);
			expect(f.description).toBe(orderBase.desc);
			expect(res.render_data.method).toBe('POST');
		});

		it('handles thrown errors and sets acquirer_down true', async () => {
			// Force toString failure by removing _id
			const badOrder = { ...orderBase };
			delete badOrder._id;

			const res = await client.createOrder(reqId, badOrder, {}, credential);
			expect(res.success).toBe(false);
			// Code uses "acquirer_down: acquirerDown || true", so always true here
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toBeTruthy();
		});
	});

	// ---------- statusCheck ----------
	describe('statusCheck', () => {
		it('fails if token is missing', async () => {
			const res = await client.statusCheck(reqId, { ...orderBase, acquirer_transaction_id: '' }, credential);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/token not found/i);
		});

		it('returns success with mapped fields when paymentTransaction present (status 0300)', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-1' };
			axios.post.mockResolvedValueOnce({
				data: {
					paymentMethod: {
						paymentTransaction: {
							identifier: 'WL-123',
							paymentType: 'CARD',
							statusCode: '0300',
							errorMessage: 'OK',
							dateTime: '11-08-2025',
						},
					},
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential.STATUS_URL,
				expect.objectContaining({
					merchant: { identifier: credential['Merchant Code'] },
					transaction: expect.objectContaining({
						token: 'WL-TOK-1',
						requestType: 'S',
					}),
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'WL-123' });
			expect(res.success).toBe(true);
			expect(res.data.status).toBe(true); // 0300 => success
			expect(res.data.status_code).toBe('0300');
			expect(res.data.acquirer_transaction_id).toBe('WL-123');
			expect(res.data.payment_method).toBe('CARD');
			expect(res.data.payment_id).toBe('WL-123');
			expect(res.data.message).toBe('OK');
		});

		it('returns failure when paymentTransaction missing', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-2' };
			axios.post.mockResolvedValueOnce({ data: { foo: 'bar' } });

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.raw_response).toEqual({ foo: 'bar' });
			expect(res.message).toMatch(/Missing payment transaction/i);
		});

		it('handles 404 from Worldline with specific message', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-NOTFOUND' };
			const err = new Error('not found');
			err.response = { status: 404, data: {} };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(false);
			expect(res.message).toBe('Transaction WL-NOTFOUND not found on Worldline.');
		});

		it('handles network error (no response)', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-3' };
			const err = new Error('timeout');
			err.request = {};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, ord, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toMatch(/No response from Worldline status check/i);
		});
	});

	// ---------- refund ----------
	describe('refund', () => {
		const acquirer_info = {
			'Merchant Code': credential['Merchant Code'],
			REFUND_URL: 'https://wl.api/refund',
		};

		it('success: status processed → REFUND_PROCESSED', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-RF', trans_id: 'TXN-RF-1' };
			axios.post.mockResolvedValueOnce({
				data: {
					status: 'processed',
					paymentMethod: { paymentTransaction: { identifier: 'RF-123', dateTime: '10-08-2025' } },
				},
			});

			const res = await client.refund(reqId, ord, acquirer_info, 5000);
			expect(axios.post).toHaveBeenCalledWith(
				acquirer_info.REFUND_URL,
				expect.objectContaining({
					merchant: { identifier: acquirer_info['Merchant Code'] },
					transaction: expect.objectContaining({
						requestType: 'R',
						token: 'WL-TOK-RF',
						amount: 5000,
					}),
				}),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/json' },
					metadata: expect.objectContaining({ steps: Steps.refund }),
				})
			);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PROCESSED');
			expect(res.refundid).toBe('RF-123');
			expect(res.payment_ref).toBe('RF-123');
			expect(res.payment_id).toBe('TXN-RF-1');
		});

		it('success: statusCode 0200 also treated as processed', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-RF2' };
			axios.post.mockResolvedValueOnce({
				data: {
					paymentMethod: { paymentTransaction: { identifier: 'RF-200', statusCode: '0200', dateTime: '10-08-2025' } },
				},
			});

			const res = await client.refund(reqId, ord, acquirer_info, 1000);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PROCESSED');
			expect(res.refundid).toBe('RF-200');
			expect(res.payment_ref).toBe('RF-200');
		});

		it('failure: refund request failed with message and status code', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-RF3' };
			axios.post.mockResolvedValueOnce({
				data: {
					message: 'Refund failed',
					paymentMethod: { paymentTransaction: { statusCode: '0400', errorMessage: 'Invalid request' } },
				},
			});

			const res = await client.refund(reqId, ord, acquirer_info, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund failed');
			expect(res.error_code).toBe('0400');
		});

		it('handles axios error with paymentTransaction.errorMessage (already processed)', async () => {
			const err = new Error('dup');
			err.response = {
				status: 409,
				data: {
					paymentMethod: { paymentTransaction: { errorMessage: 'Refund has already been processed' } },
				},
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, orderBase, acquirer_info, 1000);
			expect(res.success).toBe(false);
			// Normalized message for duplicates/already processed
			expect(res.message).toBe('Worldline Error: Refund has already been processed for this transaction');
			expect(res.acquirer_down).toBe(false);
			expect(res.error_code).toBe(409);
			expect(res.raw_response).toEqual(err.response.data);
		});

		it('handles axios error with response.message', async () => {
			const err = new Error('bad');
			err.response = { status: 400, data: { message: 'Bad merchant' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, orderBase, acquirer_info, 1000);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Worldline Error: Bad merchant');
			expect(res.acquirer_down).toBe(false);
			expect(res.error_code).toBe(400);
		});

		it('handles network error (no response) and surfaces message', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true;
			err.request = {}; // no response
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, orderBase, acquirer_info, 1000);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.error_code).toBe('UNKNOWN_ERROR');
			expect(res.message).toBe('Refund request failed: timeout');
		});
	});

	// ---------- failure_reason classification ----------
	describe('failure classification', () => {
		// statusCheck reads credential.requestURL (not STATUS_URL) for the S2S call
		const s2sCredential = { ...credential, requestURL: 'https://wl.api/status' };

		beforeEach(() => {
			// Drop stale mockResolvedValueOnce queue entries left behind by earlier
			// tests whose axios call never fired (clearAllMocks does not clear them).
			axios.post.mockReset();
		});

		const mockStatusResponse = (txn) => {
			axios.post.mockResolvedValueOnce({
				data: { paymentMethod: { paymentTransaction: { identifier: 'WL-FAIL-1', ...txn } } },
			});
		};

		it('statusCheck emits ACQUIRER failure_* fields on a failed (0399) transaction', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-F1' };
			mockStatusResponse({ statusCode: '0399', errorMessage: 'Transaction declined by issuer' });

			const res = await client.statusCheck(reqId, ord, s2sCredential);

			expect(res.success).toBe(true);
			expect(res.data.status).toBe(false);
			expect(res.data.status_code).toBe('0399');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('0399');
			expect(res.data.failure_message).toBe('Transaction declined by issuer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('statusCheck maps authentication/OTP failure messages to step 3DS', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-F2' };
			mockStatusResponse({ statusCode: '0399', errorMessage: 'OTP authentication failed' });

			const res = await client.statusCheck(reqId, ord, s2sCredential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('statusCheck emits no failure_* fields on success (0300) or pending (0398)', async () => {
			const ord = { ...orderBase, acquirer_transaction_id: 'WL-TOK-F3' };
			mockStatusResponse({ statusCode: '0300', errorMessage: 'OK' });
			const success = await client.statusCheck(reqId, ord, s2sCredential);
			expect(success.success).toBe(true);
			expect(success.data.status_code).toBe('0300');
			expect(success.data.failure_source).toBeUndefined();
			expect(success.data.failure_code).toBeUndefined();

			mockStatusResponse({ statusCode: '0398', errorMessage: 'Initiated' });
			const pending = await client.statusCheck(reqId, ord, s2sCredential);
			expect(pending.success).toBe(true);
			expect(pending.data.status_code).toBe('0398');
			expect(pending.data.failure_source).toBeUndefined();
			expect(pending.data.failure_code).toBeUndefined();
		});

		it('statusCheck (callback path) prefers tpsl_bank_cd and backfills ISO 8583 description', async () => {
			// keys: txn_status|txn_msg|txn_err_msg|clnt_txn_ref|tpsl_bank_cd|tpsl_txn_id|...
			const msg = '0399||NA|TXN-001|51|WL-CB-1|123.45||20260101120000|||||||hash';
			const ord = { ...orderBase, callbackdata: { msg } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('0399');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toMatch(/Insufficient funds/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('statusCheck (callback path) maps customer-aborted transactions to USER', async () => {
			const msg = '0392|failure|Transaction aborted by user|TXN-001|NA|WL-CB-2|123.45||20260101120000|||||||hash';
			const ord = { ...orderBase, callbackdata: { msg } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('0392');
			expect(res.data.failure_message).toBe('Transaction aborted by user');
		});

		it('statusCheck (callback path) emits no failure_* fields for pending (0396) callbacks', async () => {
			const msg = '0396|awaited|NA|TXN-001|NA|WL-CB-3|123.45||20260101120000|||||||hash';
			const ord = { ...orderBase, callbackdata: { msg } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('createOrder persists OUR_END/CREATE_ORDER failure_reason and returns flat failure_* fields on missing credentials', async () => {
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			const badCred = { 'Merchant Code': '', 'Encryption Key': '' };

			const res = await client.createOrder(reqId, orderBase, {}, badCred);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(res.failure_message).toBe('Missing required credentials');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: orderBase._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						step: 'CREATE_ORDER',
						message: 'Missing required credentials',
					}),
				}
			);
		});

		it('createOrder returns OUR_END/CREATE_ORDER failure_* fields on a thrown exception', async () => {
			const badOrder = { ...orderBase };
			delete badOrder._id; // forces a TypeError inside the try block

			const res = await client.createOrder(reqId, badOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(res.failure_message).toBeTruthy();
		});
	});
});
