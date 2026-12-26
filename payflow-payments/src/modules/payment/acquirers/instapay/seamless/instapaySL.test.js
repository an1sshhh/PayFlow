const crypto = require('crypto');

const { InstapaySeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

// --- Explicit mocks (shape matters) ---
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

describe('InstapaySeamlessClient', () => {
	let client;

	const credential = {
		PAYID: 'PID123',
		URL: 'https://instapay.example.com/pay',
		SECRETKEY: '12345678901234567890123456789012IV__XXXX', // >= 32 chars (key) + >= 16 chars (iv)
		SALT: 'SOME_SALT',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		payment_method_details: {},
	};

	const merchantInfo = {
		services: {
			banks: {
				methods: {
					HDFC: { mopcode: '3011' },
				},
			},
			wallets: {
				methods: {
					PAYTM: { mopcode: 'WLT01' },
				},
			},
		},
	};

	beforeEach(() => {
		client = new InstapaySeamlessClient();
		jest.clearAllMocks();
	});

	// ---------------------------------------------------------------------------
	// createOrder
	// ---------------------------------------------------------------------------
	describe('createOrder', () => {
		it('NETBANKING flow -> builds payload, calls generateHash, returns POST_FORM', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'NETBANKING', bank_code: 'HDFC' },
			};

			const gh = jest.spyOn(client, 'generateHash').mockResolvedValueOnce('ENC123');

			const res = await client.createOrder('REQ1', order, merchantInfo, credential);

			// verify generateHash input shape
			const calledData = gh.mock.calls[0][0];
			expect(calledData).toEqual(
				expect.objectContaining({
					PAY_ID: credential.PAYID,
					ORDER_ID: order.trans_id,
					RETURN_URL: `https://merchant.example.com/core/payment/response/${order._id}`,
					CUST_PHONE: order.customer_mobile,
					CUST_EMAIL: order.customer_email,
					AMOUNT: Math.round(order.amount * 100),
					CURRENCY_CODE: 356,
					PAYMENT_TYPE: 'NB',
					MOP_TYPE: merchantInfo.services.banks.methods.HDFC.mopcode,
				})
			);
			// verify return
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: { PAY_ID: credential.PAYID, ENCDATA: 'ENC123' },
				action_url: credential.URL,
			});
		});

		it('UPI flow -> sets PAYER_ADDRESS and returns POST_FORM', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'UPI', upi: { vpa: 'user@upi' } },
			};
			jest.spyOn(client, 'generateHash').mockResolvedValueOnce('ENC_UPI');

			const res = await client.createOrder('REQ2', order, merchantInfo, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: { PAY_ID: credential.PAYID, ENCDATA: 'ENC_UPI' },
				action_url: credential.URL,
			});
			const payload = client.generateHash.mock.calls[0][0];
			expect(payload).toEqual(
				expect.objectContaining({ PAYMENT_TYPE: 'UP', PAYER_ADDRESS: 'user@upi', MOP_TYPE: 'UP' })
			);
		});

		it('WL flow -> uses wallet mopcode and returns POST_FORM', async () => {
			const order = {
				...baseOrder,
				payment_method_details: { type: 'WL', provider: 'PAYTM' },
			};
			jest.spyOn(client, 'generateHash').mockResolvedValueOnce('ENC_WL');

			const res = await client.createOrder('REQ3', order, merchantInfo, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: { PAY_ID: credential.PAYID, ENCDATA: 'ENC_WL' },
				action_url: credential.URL,
			});
			const payload = client.generateHash.mock.calls[0][0];
			expect(payload).toEqual(
				expect.objectContaining({ PAYMENT_TYPE: 'WL', MOP_TYPE: merchantInfo.services.wallets.methods.PAYTM.mopcode })
			);
		});

		it('CARD flow -> includes card fields and returns POST_FORM', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: {
						card_number: '4111111111111111',
						exp_date: '12/30', // -> "122030"
						card_cvv: '123',
						card_holder_name: 'A B',
					},
				},
			};
			jest.spyOn(client, 'generateHash').mockResolvedValueOnce('ENC_CARD');

			const res = await client.createOrder('REQ4', order, merchantInfo, credential);

			const payload = client.generateHash.mock.calls[0][0];
			expect(payload).toEqual(
				expect.objectContaining({
					PAYMENT_TYPE: 'CARD',
					CARD_NUMBER: '4111111111111111',
					CARD_EXP_DT: '122030',
					CVV: '123',
					CARD_HOLDER_NAME: 'A B',
				})
			);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: { PAY_ID: credential.PAYID, ENCDATA: 'ENC_CARD' },
				action_url: credential.URL,
			});
		});

		it('returns {status:false} with OUR_END failure fields and persists failure_reason when generateHash returns falsy', async () => {
			jest.spyOn(client, 'generateHash').mockResolvedValueOnce('');

			const res = await client.createOrder(
				'REQ5',
				{ ...baseOrder, payment_method_details: { type: 'UPI', upi: { vpa: 'x@y' } } },
				merchantInfo,
				credential
			);

			expect(res).toEqual({
				status: false,
				failure_source: 'OUR_END',
				failure_code: 'HASH_GENERATION_FAILED',
				failure_message: 'Instapay hash generation failed',
				failure_action: null,
				failure_step: 'CREATE_ORDER',
			});
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'HASH_GENERATION_FAILED',
						message: 'Instapay hash generation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('returns {status:false} with OUR_END failure fields and persists failure_reason on thrown error', async () => {
			jest.spyOn(client, 'generateHash').mockImplementationOnce(() => {
				throw new Error('boom');
			});
			const res = await client.createOrder(
				'REQ6',
				{ ...baseOrder, payment_method_details: { type: 'UPI', upi: { vpa: 'x@y' } } },
				merchantInfo,
				credential
			);
			expect(res).toEqual({
				status: false,
				failure_source: 'OUR_END',
				failure_code: 'CREATE_ORDER_EXCEPTION',
				failure_message: 'boom',
				failure_action: null,
				failure_step: 'CREATE_ORDER',
			});
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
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

		it('still returns {status:false} when the failure_reason DB write itself fails', async () => {
			jest.spyOn(client, 'generateHash').mockResolvedValueOnce('');
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));

			const res = await client.createOrder(
				'REQ5B',
				{ ...baseOrder, payment_method_details: { type: 'UPI', upi: { vpa: 'x@y' } } },
				merchantInfo,
				credential
			);

			expect(res).toEqual(expect.objectContaining({ status: false, failure_source: 'OUR_END' }));
		});
	});

	// ---------------------------------------------------------------------------
	// statusCheck
	// ---------------------------------------------------------------------------
	describe('statusCheck', () => {
		it('posts status request with correct hash and returns normalized success', async () => {
			const order = {
				...baseOrder,
				acquirer_info: {
					PAYID: 'PID_A',
					SALT: 'SALT_A',
					STATUS_CHECK_URL: 'https://instapay.example.com/status',
				},
			};

			// Build expected hash as in code
			const phash_string =
				'AMOUNT=' +
				order.amount +
				'~CURRENCY_CODE=' +
				356 +
				'~ORDER_ID=' +
				order.trans_id +
				'~PAY_ID=' +
				order.acquirer_info.PAYID +
				'~TXNTYPE=STATUS' +
				order.acquirer_info.SALT;

			const expectedHash = crypto.createHash('sha256').update(phash_string).digest('hex').toUpperCase();

			axios.post.mockResolvedValueOnce({
				data: {
					RESPONSE_CODE: '00',
					ORIG_TXN_ID: 'ORIG123',
					PAYMENT_TYPE: 'NB',
					TXN_ID: 'TXN999',
					PG_TXN_MESSAGE: 'Captured',
				},
			});

			const res = await client.statusCheck('REQ7', order, credential);

			// call details
			expect(axios.post).toHaveBeenCalledWith(
				order.acquirer_info.STATUS_CHECK_URL,
				expect.objectContaining({
					PAY_ID: order.acquirer_info.PAYID,
					ORDER_ID: order.trans_id,
					AMOUNT: order.amount,
					TXNTYPE: 'STATUS',
					CURRENCY_CODE: 356,
					HASH: expectedHash,
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						Authentication: expectedHash,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId: 'REQ7',
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res).toEqual({
				status: true,
				status_code: '00',
				payment_ref: 'ORIG123',
				payment_type: 'NB',
				payment_id: 'TXN999',
				message: 'Captured',
				raw_response: expect.objectContaining({ RESPONSE_CODE: '00' }),
			});
		});

		const failedOrder = {
			...baseOrder,
			acquirer_info: {
				PAYID: 'PID_A',
				SALT: 'SALT_A',
				STATUS_CHECK_URL: 'https://instapay.example.com/status',
			},
		};

		it('FAILED response -> emits ACQUIRER failure_* fields at AUTHORIZATION', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					RESPONSE_CODE: '0999',
					ORIG_TXN_ID: 'ORIG124',
					PAYMENT_TYPE: 'NB',
					TXN_ID: 'TXN1000',
					PG_TXN_MESSAGE: 'Transaction Failed',
				},
			});

			const res = await client.statusCheck('REQ9', failedOrder, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					status_code: '0999',
					failure_source: 'ACQUIRER',
					failure_code: '0999',
					failure_message: 'Transaction Failed',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('customer cancellation -> failure_source USER', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					RESPONSE_CODE: '0398',
					TXN_ID: 'TXN1001',
					PG_TXN_MESSAGE: 'Transaction cancelled by user',
				},
			});

			const res = await client.statusCheck('REQ10', failedOrder, credential);

			expect(res).toEqual(
				expect.objectContaining({
					failure_source: 'USER',
					failure_code: '0398',
					failure_message: 'Transaction cancelled by user',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('authentication/OTP failure -> failure_step 3DS', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					RESPONSE_CODE: '0397',
					TXN_ID: 'TXN1002',
					PG_TXN_MESSAGE: 'OTP authentication failed',
				},
			});

			const res = await client.statusCheck('REQ11', failedOrder, credential);

			expect(res).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: '0397',
					failure_message: 'OTP authentication failed',
					failure_step: '3DS',
				})
			);
		});

		it('pending response -> no failure_* fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					RESPONSE_CODE: '0002',
					TXN_ID: 'TXN1003',
					PG_TXN_MESSAGE: 'Transaction Pending',
				},
			});

			const res = await client.statusCheck('REQ12', failedOrder, credential);

			expect(res.status).toBe(true);
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_code).toBeUndefined();
			expect(res.failure_message).toBeUndefined();
			expect(res.failure_step).toBeUndefined();
		});

		it('success message with non-success code -> no failure_* fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					RESPONSE_CODE: '0300',
					TXN_ID: 'TXN1004',
					PG_TXN_MESSAGE: 'Transaction Successful',
				},
			});

			const res = await client.statusCheck('REQ13', failedOrder, credential);

			expect(res.status).toBe(true);
			expect(res.failure_source).toBeUndefined();
			expect(res.failure_step).toBeUndefined();
		});

		it('returns failure with message when axios throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('down'));
			const res = await client.statusCheck(
				'REQ8',
				{
					...baseOrder,
					acquirer_info: { PAYID: 'X', SALT: 'S', STATUS_CHECK_URL: 'https://status' },
				},
				credential
			);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/down/);
		});
	});

	// ---------------------------------------------------------------------------
	// encryptSignature
	// ---------------------------------------------------------------------------
	describe('encryptSignature', () => {
		it('returns data with appended uppercase SHA256 hash', async () => {
			const data = 'A=1~B=2';
			const salt = 'SALTZ';
			const expectedHash = crypto
				.createHash('sha256')
				.update(data + salt)
				.digest('hex')
				.toUpperCase();

			const res = await client.encryptSignature(data, salt);
			expect(res).toBe(`${data}~HASH=${expectedHash}`);
		});

		it('returns empty string on error', async () => {
			const spy = jest.spyOn(crypto, 'createHash').mockImplementation(() => {
				throw new Error('boom');
			});

			const res = await client.encryptSignature('anything', 'SALT');
			expect(res).toBe('');

			spy.mockRestore();
		});
	});

	// ---------------------------------------------------------------------------
	// encryptRequest / decryptRequest
	// ---------------------------------------------------------------------------
	describe('encryptRequest/decryptRequest', () => {
		it('round-trips plaintext using AES-256-CBC with provided key/iv', async () => {
			const key = credential.SECRETKEY.substring(0, 32);
			const iv = credential.SECRETKEY.substring(0, 16);
			const plaintext = 'k=v&x=y';

			const enc = await client.encryptRequest(plaintext, key, iv);
			expect(typeof enc).toBe('string');
			expect(enc.length).toBeGreaterThan(0);

			const dec = await client.decryptRequest(enc, key, iv);
			expect(dec).toBe(plaintext);
		});

		it('returns empty string on encryption error', async () => {
			const enc = await client.encryptRequest('abc', 'short', 'short');
			expect(enc).toBe('');
		});

		it('returns empty string on decryption error', async () => {
			const dec = await client.decryptRequest('not-base64', 'short', 'short');
			expect(dec).toBe('');
		});
	});

	// ---------------------------------------------------------------------------
	// generateHash
	// ---------------------------------------------------------------------------
	describe('generateHash', () => {
		it('sorts parameters, signs with salt, then encrypts with SECRETKEY', async () => {
			const params = { B: 2, A: 1 };
			const salt = 'SALT1';
			const secret = credential.SECRETKEY;

			const spySig = jest.spyOn(client, 'encryptSignature').mockResolvedValueOnce('A=1~B=2~HASH=H');
			const spyEnc = jest.spyOn(client, 'encryptRequest').mockResolvedValueOnce('ENCODED');

			const res = await client.generateHash(params, salt, secret);
			expect(res).toBe('ENCODED');

			expect(spySig).toHaveBeenCalledWith('A=1~B=2', salt);
			expect(spyEnc).toHaveBeenCalledWith('A=1~B=2~HASH=H', secret.substring(0, 32), secret.substring(0, 16));
		});

		it('returns empty string on error', async () => {
			jest.spyOn(client, 'encryptSignature').mockImplementationOnce(() => {
				throw new Error('boom');
			});
			const res = await client.generateHash({ A: 1 }, 'SALT', credential.SECRETKEY);
			expect(res).toBe('');
		});
	});
});
