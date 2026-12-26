const crypto = require('crypto');

const jwt = require('jsonwebtoken');

const { Twoc2pSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

// jsonwebtoken and node-jose are REAL here — sign/verify round-trips with the
// test secret so the client's jwt.verify of the mocked acquirer response
// succeeds, and _encryptCard runs against a real RSA public key.
jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

// A real RSA keypair so _encryptCard produces a genuine compact JWE.
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
	modulusLength: 2048,
	publicKeyEncoding: { type: 'spki', format: 'pem' },
	privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

describe('Twoc2pSeamlessClient', () => {
	let client;
	const reqId = 'REQ-2C2P-SL';
	const credential = {
		MERCHANT_ID: 'JT01',
		SECRET_KEY: 'test_secret_key_2c2p',
		PUBLIC_KEY_PEM: publicKey,
		BASE_URL: 'https://sandbox-pgw.2c2p.com',
	};
	const baseOrder = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'THB',
		amount: 100.0,
		ord_title: 'Order title',
		desc: 'desc',
		customer_first_name: 'A',
		customer_last_name: 'B',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	const sign = (obj) => jwt.sign(obj, credential.SECRET_KEY, { algorithm: 'HS256' });

	beforeEach(() => {
		client = new Twoc2pSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({ acknowledged: true });
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render (no acquirer call)', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('fails closed with OUR_END when PUBLIC_KEY_PEM is missing (no raw PAN sent)', async () => {
			const res = await client.createOrder(reqId, baseOrder, null, {
				MERCHANT_ID: 'JT01',
				SECRET_KEY: 'test_secret_key_2c2p',
			});

			expect(res.status).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_ENCRYPTION_KEY',
						step: 'CREATE_ORDER',
					}),
				}
			);
			// The card was never transmitted anywhere.
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('fails with OUR_END when credentials are missing (no acquirer call)', async () => {
			const res = await client.createOrder(reqId, baseOrder, null, { MERCHANT_ID: '', SECRET_KEY: '' });

			expect(res.status).toBe(false);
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

		it('frictionless success (respCode 0000, no redirect) -> success action_url to our handler', async () => {
			// 1st POST = paymentToken, 2nd POST = do-payment.
			axios.post
				.mockResolvedValueOnce({ data: { payload: sign({ respCode: '0000', paymentToken: 'PT-1' }) } })
				.mockResolvedValueOnce({ data: { payload: sign({ respCode: '0000', status: 'A' }) } });

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'PT-1' });

			// The token request carried the numeric currency + major-unit amount.
			const [, tokenBody] = axios.post.mock.calls[0];
			const decodedTokenReq = jwt.verify(tokenBody.payload, credential.SECRET_KEY);
			expect(decodedTokenReq.currencyCode).toBe('764');
			expect(decodedTokenReq.amount).toBe(100);

			// The do-payment request carried an encrypted card blob (compact JWE, 5
			// dot-separated parts) and NEVER the raw PAN.
			const [, payBody] = axios.post.mock.calls[1];
			const decodedPayReq = jwt.verify(payBody.payload, credential.SECRET_KEY);
			const enc = decodedPayReq.payment.data.encCardData;
			expect(typeof enc).toBe('string');
			expect(enc.split('.')).toHaveLength(5);
			expect(payBody.payload).not.toContain('4242424242424242');
		});

		it('3DS required (respCode 0000 + redirect) -> POST_FORM to the 3DS url', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { payload: sign({ respCode: '0000', paymentToken: 'PT-2' }) } })
				.mockResolvedValueOnce({
					data: {
						payload: sign({
							respCode: '0000',
							webPaymentUrl: 'https://sandbox-pgw.2c2p.com/3ds/redirect/PT-2',
						}),
					},
				});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://sandbox-pgw.2c2p.com/3ds/redirect/PT-2',
			});
		});

		it('decline (non-0000 do-payment) -> error render + ACQUIRER failure_reason persisted', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { payload: sign({ respCode: '0000', paymentToken: 'PT-3' }) } })
				.mockResolvedValueOnce({
					data: { payload: sign({ respCode: '2001', respDesc: 'Transaction declined by issuer', status: 'F' }) },
				});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '2001',
						message: 'Transaction declined by issuer',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a failed paymentToken (non-0000) as an ACQUIRER failure (no do-payment call)', async () => {
			axios.post.mockResolvedValueOnce({
				data: { payload: sign({ respCode: '4001', respDesc: 'Authentication failed' }) },
			});

			const res = await client.createOrder(reqId, baseOrder, null, credential);

			expect(res.status).toBe(false);
			expect(axios.post).toHaveBeenCalledTimes(1);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({ source: 'ACQUIRER', code: '4001', step: 'CREATE_ORDER' }),
				}
			);
		});

		it('sends the do-payment request signed by SECRET_KEY with channelCode CC', async () => {
			axios.post
				.mockResolvedValueOnce({ data: { payload: sign({ respCode: '0000', paymentToken: 'PT-4' }) } })
				.mockResolvedValueOnce({ data: { payload: sign({ respCode: '0000', status: 'S' }) } });

			await client.createOrder(reqId, baseOrder, null, credential);

			const [url, payBody, cfg] = axios.post.mock.calls[1];
			expect(url).toBe('https://sandbox-pgw.2c2p.com/payment/4.3/payment');
			const decodedPayReq = jwt.verify(payBody.payload, credential.SECRET_KEY);
			expect(decodedPayReq.paymentToken).toBe('PT-4');
			expect(decodedPayReq.payment.code.channelCode).toBe('CC');
			expect(decodedPayReq.payment.data.name).toBe('A B');
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.processTransaction, type: 'SL' }));
		});
	});

	describe('statusCheck', () => {
		it('returns success when respCode 0000 and status S (settled) and records tranRef', async () => {
			axios.post.mockResolvedValueOnce({
				data: { payload: sign({ respCode: '0000', status: 'S', tranRef: 'TR-1', invoiceNo: 'TXN-1' }) },
			});

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('S');
			expect(res.data.payment_id).toBe('TR-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { acquirer_transaction_id: 'TR-1' });
			const [, inquiryBody, cfg] = axios.post.mock.calls[0];
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.statusCheck, type: 'SL' }));
			expect(jwt.verify(inquiryBody.payload, credential.SECRET_KEY).invoiceNo).toBe('TXN-1');
		});

		it('classifies a failed (F) status as an ACQUIRER failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					payload: sign({ respCode: '2001', status: 'F', tranRef: 'TR-2', respDesc: 'Transaction declined by issuer' }),
				},
			});

			const res = await client.statusCheck(reqId, baseOrder, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('2001');
			expect(res.data.failure_message).toBe('Transaction declined by issuer');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});
	});

	describe('webhook', () => {
		it('verifies a valid signed payload (secret threaded via credential) and reads the result', async () => {
			const payload = sign({ respCode: '0000', status: 'A', tranRef: 'TR-1', invoiceNo: 'TXN-1' });

			const res = await client.webhook({ payload, credential: { SECRET_KEY: credential.SECRET_KEY } });

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('TR-1');
			expect(res.data.payment_ref).toBe('TXN-1');
		});

		it('rejects a tampered payload (bad signature -> verified false, OUR_END)', async () => {
			const forged = jwt.sign({ respCode: '0000', status: 'A', tranRef: 'TR-9' }, 'wrong_secret', {
				algorithm: 'HS256',
			});

			const res = await client.webhook({ payload: forged, credential: { SECRET_KEY: credential.SECRET_KEY } });

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('fails closed (OUR_END) when no secret is available to verify the payload', async () => {
			const payload = sign({ respCode: '0000', status: 'A', tranRef: 'TR-1' });

			const res = await client.webhook({ payload });

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.failure_code).toBe('WEBHOOK_NO_SECRET');
		});
	});

	describe('_encryptCard', () => {
		it('produces a compact JWE decryptable with the private key, bundling the card blob', async () => {
			const jwe = await client._encryptCard(baseOrder.payment_method_details.card_details, publicKey);
			expect(jwe.split('.')).toHaveLength(5);

			// Decrypt with the private key to confirm the blob round-trips.
			const jose = require('node-jose');
			const keystore = jose.JWK.createKeyStore();
			const key = await keystore.add(privateKey, 'pem');
			const result = await jose.JWE.createDecrypt(key).decrypt(jwe);
			const blob = JSON.parse(result.plaintext.toString('utf8'));
			expect(blob).toEqual({ cardnumber: '4242424242424242', month: '12', year: '2030', cvv: '123' });
		});
	});
});
