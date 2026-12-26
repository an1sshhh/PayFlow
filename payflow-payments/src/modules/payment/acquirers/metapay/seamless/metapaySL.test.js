// --- Mocks MUST be declared before requiring the module under test ---
jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/apiAuth.js', () => {
	// Mock the Mongoose model so it works as a constructor (new db_auth(...).save())
	// and also exposes static methods (find, updateOne).
	const Ctor = jest.fn(function (doc) {
		this.__doc = doc;
		this.save = jest.fn().mockResolvedValue({});
	});
	Ctor.find = jest.fn();
	Ctor.updateOne = jest.fn().mockResolvedValue({});
	return Ctor;
});

// Now require after mocks
const { MetapaySeamlessClient } = require('./index.js');
const db_auth = require('../../../../../database/models/apiAuth.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

// ---------------------------------------------------------------------

describe('MetapaySeamlessClient', () => {
	let client;

	const credential = {
		URL: 'https://metapay.example.com/',
		API_KEY: 'api_key',
		SECRET: 'secret',
		EWALLET: 'ewallet',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 5000, // paise (₹50)
		acquirer_info: credential,
		transfer_type: { type: 'bank', mode: 'IMPS', ifsc_code: 'HDFC0001234', account_number: '1234567890' },
		purpose: 'John Doe',
		phonenumber: '9999999999',
	};

	beforeEach(() => {
		client = new MetapaySeamlessClient();
		jest.clearAllMocks();
	});

	// -------------------------------------------------------------------
	// getToken
	// -------------------------------------------------------------------
	describe('getToken', () => {
		const dbToken = { token: 'DB_TOKEN', merchantdata: { email_id: 'merchant@ex.com' } };
		const wrappedDbToken = { auth_token: JSON.stringify(dbToken), counter: 5, _id: 'AUTH1' };

		function mockFindChain(resultArray) {
			const limit = jest.fn().mockResolvedValue(resultArray);
			const sort = jest.fn().mockReturnValue({ limit });
			db_auth.find.mockReturnValue({ sort });
			return { sort, limit };
		}

		it('uses DB token when present and counter < 101, and increments counter for direct_api', async () => {
			mockFindChain([wrappedDbToken]);

			const res = await client.getToken('REQ1', baseOrder, credential, 'direct_api');

			expect(db_auth.find).toHaveBeenCalled();
			expect(db_auth.updateOne).toHaveBeenCalledWith({ _id: 'AUTH1' }, { counter: wrappedDbToken.counter + 1 });
			expect(res).toEqual(dbToken);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('uses DB token without increment when tag is status_api', async () => {
			mockFindChain([wrappedDbToken]);

			const res = await client.getToken('REQ2', baseOrder, credential, 'status_api');

			expect(db_auth.find).toHaveBeenCalled();
			expect(db_auth.updateOne).not.toHaveBeenCalled();
			expect(res).toEqual(dbToken);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('requests new token when none in DB (or counter >=101), then saves it', async () => {
			mockFindChain([]); // no records in DB

			axios.post.mockResolvedValueOnce({ data: { token: 'NEW_TOKEN', merchantdata: { email_id: 'm@ex.com' } } });

			const res = await client.getToken('REQ3', baseOrder, credential, 'direct_api');

			// token API call with headers + metadata
			expect(axios.post).toHaveBeenCalledWith(
				credential.URL + 'get_payment_token',
				{},
				expect.objectContaining({
					headers: expect.objectContaining({
						'API-KEY': credential.API_KEY,
						SECRET: credential.SECRET,
						EWALLET: credential.EWALLET,
					}),
					metadata: expect.objectContaining({ steps: Steps.getToken }),
				})
			);

			// a new db_auth doc was created and saved
			expect(db_auth).toHaveBeenCalledTimes(1); // constructor
			const instance = db_auth.mock.instances[0];
			expect(instance).toBeDefined();
			expect(instance.save).toBeDefined();
			expect(instance.save).toHaveBeenCalled();

			expect(res).toEqual({ token: 'NEW_TOKEN', merchantdata: { email_id: 'm@ex.com' } });
		});

		it('propagates errors (rejects) if token request fails', async () => {
			mockFindChain([]);
			const err = new Error('down');
			axios.post.mockRejectedValueOnce(err);

			await expect(client.getToken('REQ4', baseOrder, credential, 'direct_api')).rejects.toThrow('down');
		});
	});

	// -------------------------------------------------------------------
	// createPayout
	// -------------------------------------------------------------------
	describe('createPayout', () => {
		it('posts to custom_create_payout_order with headers+metadata and returns data', async () => {
			const token = { token: 'TKN' };
			const data = { any: 'payload' };
			axios.post.mockResolvedValueOnce({ data: { ok: 1 } });

			const res = await client.createPayout('REQ5', baseOrder, token, credential, data);

			expect(axios.post).toHaveBeenCalledWith(
				credential.URL + 'custom_create_payout_order',
				data,
				expect.objectContaining({
					headers: expect.objectContaining({
						SECRET: credential.SECRET,
						token: token.token,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({ steps: Steps.createOrder }),
				})
			);
			expect(res).toEqual({ ok: 1 });
		});

		it('throws on axios error', async () => {
			axios.post.mockRejectedValueOnce(new Error('fail'));
			await expect(client.createPayout('REQ6', baseOrder, { token: 'T' }, credential, {})).rejects.toThrow('fail');
		});
	});

	// -------------------------------------------------------------------
	// fetchPayment
	// -------------------------------------------------------------------
	describe('fetchPayment', () => {
		it('posts to fetch_payment with headers+metadata and returns data', async () => {
			const token = { token: 'TKN' };
			const orderid = { order_id: baseOrder.trans_id };
			axios.post.mockResolvedValueOnce({ data: { status: 'SUCCESS', pay_id: 'PID1' } });

			const res = await client.fetchPayment('REQ7', baseOrder, orderid, credential, token);

			expect(axios.post).toHaveBeenCalledWith(
				credential.URL + 'fetch_payment',
				orderid,
				expect.objectContaining({
					headers: expect.objectContaining({
						SECRET: credential.SECRET,
						token: token.token,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res).toEqual({ status: 'SUCCESS', pay_id: 'PID1' });
		});

		it('throws on axios error', async () => {
			axios.post.mockRejectedValueOnce(new Error('nope'));
			await expect(
				client.fetchPayment('REQ8', baseOrder, { order_id: baseOrder.trans_id }, credential, { token: 'T' })
			).rejects.toThrow('nope');
		});
	});

	// -------------------------------------------------------------------
	// payoutTransaction
	// -------------------------------------------------------------------
	describe('payoutTransaction', () => {
		it('bank flow: builds request, gets token, calls createPayout, normalizes success', async () => {
			const token = { token: 'TOK', merchantdata: { email_id: 'm@ex.com' } };
			const cp = {
				data: { payment_id: 'PAY123', transaction_status: 'SUCCESS' },
				message: 'ok',
			};

			jest.spyOn(client, 'getToken').mockResolvedValueOnce(token);
			const sp = jest.spyOn(client, 'createPayout').mockResolvedValueOnce(cp);

			const res = await client.payoutTransaction('REQ9', baseOrder, {});

			// ensure correct request object passed to createPayout
			expect(sp).toHaveBeenCalledWith(
				'REQ9',
				baseOrder,
				token,
				credential,
				expect.objectContaining({
					cust_order_id: baseOrder.trans_id,
					amount: (baseOrder.amount / 100).toFixed(2),
					payment_mode: baseOrder.transfer_type.mode,
					recipient_name: baseOrder.purpose,
					recipient_email: token.merchantdata.email_id,
					recipient_phone: baseOrder.phonenumber,
					ifsc: baseOrder.transfer_type.ifsc_code,
					account: baseOrder.transfer_type.account_number,
					beneficiary_account_type: 'bank',
				})
			);

			expect(res).toEqual({
				success: true,
				data: expect.objectContaining({
					status_code: 'SUCCESS',
					acquirer_transaction_id: 'PAY123',
					payment_id: baseOrder.trans_id,
					payment_ref: baseOrder._id,
					raw_response: expect.any(Object),
				}),
			});
		});

		it('returns normalized failure when createPayout returns result=failure', async () => {
			const token = { token: 'TOK', merchantdata: { email_id: 'm@ex.com' } };
			jest.spyOn(client, 'getToken').mockResolvedValueOnce(token);
			jest.spyOn(client, 'createPayout').mockResolvedValueOnce({
				result: 'failure',
				message: 'bad',
				pay_id: 'P0',
			});

			const res = await client.payoutTransaction('REQ10', baseOrder, {});
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILURE');
			expect(res.data.message).toBe('bad');
			expect(res.data.acquirer_transaction_id).toBe('P0');
		});

		it('catches exception and returns normalized error', async () => {
			jest.spyOn(client, 'getToken').mockRejectedValueOnce(new Error('boom'));

			const res = await client.payoutTransaction('REQ11', baseOrder, {});
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILURE');
			expect(res.data.message).toBe('boom');
			expect(res.data.payment_id).toBe(baseOrder.trans_id);
		});
	});

	// -------------------------------------------------------------------
	// payoutTransactionStatus
	// -------------------------------------------------------------------
	describe('payoutTransactionStatus', () => {
		it('returns normalized failure when gateway says Status=fail', async () => {
			const order = {
				...baseOrder,
				transfer_type: { type: 'upi' },
			};

			jest.spyOn(client, 'getToken').mockResolvedValueOnce({ token: 'T' });
			jest.spyOn(client, 'fetchPayment').mockResolvedValueOnce({ Status: 'fail', message: 'nope', pay_id: 'X1' });

			const res = await client.payoutTransactionStatus('REQ12', order, {});
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILURE');
			expect(res.data.message).toBe('nope');
			expect(res.data.acquirer_transaction_id).toBe('X1');
		});

		it('bank flow: maps data.payment_id/status and returns normalized success', async () => {
			const order = { ...baseOrder, transfer_type: { type: 'bank' } };

			jest.spyOn(client, 'getToken').mockResolvedValueOnce({ token: 'T' });
			jest.spyOn(client, 'fetchPayment').mockResolvedValueOnce({
				status: 'SUCCESS',
				message: 'ok',
				data: { payment_id: 'P123', transaction_status: 'SUCCESS' },
			});

			const res = await client.payoutTransactionStatus('REQ13', order, {});
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('SUCCESS');
			expect(res.data.acquirer_transaction_id).toBe('P123');
			expect(res.data.payment_id).toBe(order.trans_id);
		});

		it('catches error and returns normalized STATUS_CHECK_ERROR', async () => {
			jest.spyOn(client, 'getToken').mockRejectedValueOnce(new Error('down'));

			const res = await client.payoutTransactionStatus('REQ14', baseOrder, {});
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.message).toBe('down');
		});
	});
});
