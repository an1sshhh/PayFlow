const crypto = require('crypto');

const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { EpayNonSeamlessClient } = require('./index.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

// OpenSSL EVP_BytesToKey (MD5) — mirrors the derivation in ./index.js so the
// tests can build encrypted EPAY status responses the client can decrypt.
function evpBytesToKey(pass, salt, keyLen, ivLen) {
	let keyIv = Buffer.alloc(0);
	let prev = Buffer.alloc(0);
	while (keyIv.length < keyLen + ivLen) {
		const m = crypto.createHash('md5'); // NOSONAR: Required for OpenSSL EVP_BytesToKey compatibility
		m.update(Buffer.concat([prev, Buffer.from(pass, 'utf8'), salt]));
		prev = m.digest();
		keyIv = Buffer.concat([keyIv, prev]);
	}
	return { key: keyIv.subarray(0, keyLen), iv: keyIv.subarray(keyLen, keyLen + ivLen) };
}

function encryptEpayPayload(payload, password) {
	const salt = crypto.randomBytes(8);
	const { key, iv } = evpBytesToKey(password, salt, 32, 16);
	const cipher = crypto.createCipheriv('aes-256-cbc', key, iv); //NOSONAR
	const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
	return Buffer.concat([Buffer.from('Salted__'), salt, encrypted]).toString('base64');
}

describe('EpayNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-EPAY-1';

	const baseOrder = {
		_id: 'OID-EPAY-1',
		amount: 250.75,
		trans_id: 'TXN-EPAY-001',
		customer_mobile: '9999999999',
	};

	const credential = {
		MID: 'EPAY-MID-1',
		TID: 'EPAY-TID-1',
		API_VERSION: '1.0',
		SOURCE: 'WEB',
		HASHSALT: 'hash-salt-1',
		BASE_URL: 'https://epay.example/pay',
		API_URL: 'https://epay.example/status',
		USERID: 'user-1',
		PASSWORD: 'pass-1',
		ENC_DEC_KEY: 'enc-dec-key-1',
	};

	const statusResponse = (payload) => ({
		data: { data: encryptEpayPayload(payload, credential.ENC_DEC_KEY) },
	});

	beforeEach(() => {
		client = new EpayNonSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	describe('statusCheck failure classification', () => {
		it('TXN_FAILURE returns flat ACQUIRER failure_* fields with the EPAY remark', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					status: 'TXN_FAILURE',
					respCode: '227',
					remark: 'Transaction declined by bank',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('TXN_FAILURE');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('227');
			expect(res.data.failure_message).toBe('Transaction declined by bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
			expect(res.data.failure_action).toBeNull();
		});

		it('TXN_FAILURE without respCode falls back to the status as failure_code', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					status: 'TXN_FAILURE',
					remark: 'Payment could not be processed',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.data.failure_code).toBe('TXN_FAILURE');
			expect(res.data.failure_message).toBe('Payment could not be processed');
		});

		it('customer cancellation remark is classified as USER', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					status: 'TXN_FAILURE',
					remark: 'Transaction cancelled by user',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Transaction cancelled by user');
		});

		it('authentication/OTP failure is classified with step 3DS', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					status: 'TXN_FAILURE',
					remark: 'OTP authentication failed',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.data.failure_step).toBe('3DS');
			expect(res.data.failure_source).toBe('ACQUIRER');
		});

		it('TXN_SUCCESS carries no failure_* fields and persists the acquirer txn id', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					status: 'TXN_SUCCESS',
					walletRedemptionTxnId: 'EPAY-TXN-OK',
					remark: 'Success',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('TXN_SUCCESS');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ acquirer_transaction_id: 'EPAY-TXN-OK' }
			);
		});

		it('TXN_PENDING carries no failure_* fields', async () => {
			axios.post.mockResolvedValueOnce(
				statusResponse({
					status: 'TXN_PENDING',
					remark: 'Transaction pending',
				})
			);

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.data.status_code).toBe('TXN_PENDING');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
		});
	});

	describe('createOrder failure classification', () => {
		it('hash generation failure persists an OUR_END failure_reason with step CREATE_ORDER', async () => {
			const badCredential = { ...credential, TID: undefined };

			const res = await client.createOrder(reqId, baseOrder, {}, badCredential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('HASH_GENERATION_FAILED');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'HASH_GENERATION_FAILED',
						message: 'Hash generation failed: missing or invalid required data.',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('exception persists an OUR_END failure_reason and returns flat failure_* fields', async () => {
			const res = await client.createOrder(reqId, baseOrder, {}, null);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				expect.objectContaining({
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						step: 'CREATE_ORDER',
					}),
				})
			);
		});

		it('success path does not write a failure_reason', async () => {
			const res = await client.createOrder(reqId, baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(res.failure_source).toBeUndefined();
			expect(Order.updateOne).not.toHaveBeenCalled();
		});
	});

	describe('webhook failure classification', () => {
		const failedHook = {
			status: 'TXN_FAILURE',
			porderid: 'TXN-EPAY-001',
			walletRedemptionTxnId: 'EPAY-TXN-9',
			txnAmount: '250.75',
			remark: 'Insufficient wallet balance',
		};

		it('failed webhook persists failure_reason in the $set and returns flat failure_* fields', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-EPAY-1', amount: 250.75 });

			const res = await client.webhook(failedHook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-EPAY-001' },
				{
					$set: expect.objectContaining({
						status: 'FAIL',
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: 'TXN_FAILURE',
							message: 'Insufficient wallet balance',
							step: 'WEBHOOK',
						}),
					}),
				},
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('TXN_FAILURE');
			expect(res.failure_message).toBe('Insufficient wallet balance');
			expect(res.failure_step).toBe('WEBHOOK');
		});

		it('cancelled webhook is classified as USER', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-EPAY-1' });

			const res = await client.webhook({
				...failedHook,
				remark: 'Transaction cancelled by customer',
			});

			expect(res.failure_source).toBe('USER');
			expect(res.failure_message).toBe('Transaction cancelled by customer');
		});

		it('successful webhook does not add failure_reason to the update', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-EPAY-1' });

			const res = await client.webhook({
				...failedHook,
				status: 'TXN_SUCCESS',
				remark: 'Success',
			});

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN-EPAY-001' },
				{ $set: { status: 'CAPTURED', acquirer_transaction_id: 'EPAY-TXN-9' } },
				{ new: true, lean: true }
			);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.failure_source).toBeUndefined();
		});

		it('pending webhook does not add failure_reason to the update', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'OID-EPAY-1' });

			const res = await client.webhook({
				...failedHook,
				status: 'TXN_PENDING',
				remark: 'Awaiting confirmation',
			});

			expect(res.status_code).toBe('PENDING');
			expect(res.failure_source).toBeUndefined();
		});
	});
});
