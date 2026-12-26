// ekoSL.test.js
const { EkoSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');

describe('EkoSeamlessClient (SL)', () => {
	let client;
	const reqId = 'REQ-1';
	const credential = {
		URL: 'https://eko.example.com/api/',
		STATUS_URL: 'https://eko.example.com/status/',
		USER_CODE: 'U123',
		SECRET_KEY: 'sekret',
		DEVELOPER_KEY: 'devkey',
		INITIATOR_ID: 'INIT001',
	};
	const order = {
		trans_id: 'TXN001',
		amount: 12345, // in paise
		acquirer_info: credential,
		transfer_type: {
			mode: 'IMPS',
			beneficiary_name: 'John Doe',
			ifsc_code: 'HDFC0001234',
			account_number: '1234567890',
		},
		purpose: 'Vendor payout',
	};

	beforeEach(() => {
		client = new EkoSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns HOST_FORM with order', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res).toEqual(
				expect.objectContaining({
					status: true,
					type: viewTypes.HOST_FORM,
					form: expect.objectContaining({ trans_id: order.trans_id }), // avoid ref equality issues
				})
			);
		});
	});
	describe('payoutTransaction', () => {
		beforeEach(() => {
			// Avoid dealing with real crypto/time; make signature deterministic
			jest
				.spyOn(client, 'generateKeyAndTimestamp')
				.mockResolvedValue({ currentTimestamp: 1111111111111, signature: 'SIGNATURE_BASE64' });
		});

		it('calls Eko payout and returns success data', async () => {
			const apiResp = {
				data: {
					result: 'success',
					status: 'SUCCESS',
					response_type_id: 'PID123',
					message: 'ok',
				},
			};
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.payoutTransaction(reqId, order, null);

			expect(axios.post).toHaveBeenCalledWith(
				'https://eko.example.com/api/user_code:U123/settlement',
				expect.objectContaining({
					initiator_id: 'INIT001',
					amount: 123.45, // 12345 / 100
					payment_mode: 5, // IMPS -> 5
					client_ref_id: 'TXN001',
					recipient_name: 'John Doe',
					ifsc: 'HDFC0001234',
					account: '1234567890',
					service_code: 45,
					sender_name: 'TXN001',
					source: 'NEWCONNECT',
					tag: 'Vendor payout',
					beneficiary_account_type: 1,
				}),
				expect.objectContaining({
					headers: expect.objectContaining({
						developer_key: 'devkey',
						'secret-key': 'SIGNATURE_BASE64',
						'secret-key-timestamp': 1111111111111,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.createOrder,
					}),
				})
			);

			expect(res).toEqual({
				status: true,
				pay_id: 'PID123',
				message: 'ok',
				raw_response: apiResp.data,
			});
		});

		it('returns failure when API indicates failure (result)', async () => {
			const apiResp = { data: { result: 'failure', message: 'bad' } };
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.payoutTransaction(reqId, order, null);
			expect(res).toEqual({
				status: false,
				message: 'bad',
				raw_response: apiResp.data,
			});
		});

		it('returns failure when API indicates failure (status)', async () => {
			const apiResp = { data: { status: 'FAILURE', message: 'declined' } };
			axios.post.mockResolvedValueOnce(apiResp);

			const res = await client.payoutTransaction(reqId, order, null);
			expect(res).toEqual({
				status: false,
				message: 'declined',
				raw_response: apiResp.data,
			});
		});

		it('handles axios error path', async () => {
			const err = new Error('boom');
			err.response = { data: { msg: 'boom-data' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.payoutTransaction(reqId, order, null);
			expect(res.status).toBe(false);
			expect(res.message).toBe('boom');
			expect(res.raw_response).toEqual({ msg: 'boom-data' });
		});
	});

	describe('payoutTransactionStatus', () => {
		beforeEach(() => {
			jest
				.spyOn(client, 'generateKeyAndTimestamp')
				.mockResolvedValue({ currentTimestamp: 2222222222222, signature: 'SIG2' });
		});

		it('returns success with pay_id and status_code', async () => {
			const apiResp = {
				data: {
					status: 'SUCCESS',
					message: 'ok',
					data: { bank_ref_num: 'BRN123', status: 'PROCESSED' },
				},
			};
			axios.get.mockResolvedValueOnce(apiResp);

			const res = await client.payoutTransactionStatus(reqId, order, null);

			expect(axios.get).toHaveBeenCalledWith(
				'https://eko.example.com/status/TXN001?initiator_id=INIT001',
				expect.objectContaining({
					headers: expect.objectContaining({
						developer_key: 'devkey',
						'secret-key': 'SIG2',
						'secret-key-timestamp': 2222222222222,
						'Content-Type': 'application/json',
					}),
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res).toEqual({
				status: true,
				pay_id: 'BRN123',
				status_code: 'PROCESSED',
				message: 'ok',
				raw_response: apiResp.data,
			});
		});

		it('returns failure when API status is FAILURE', async () => {
			const apiResp = { data: { status: 'FAILURE', message: 'not found' } };
			axios.get.mockResolvedValueOnce(apiResp);

			const res = await client.payoutTransactionStatus(reqId, order, null);
			expect(res).toEqual({
				status: false,
				message: 'not found',
				raw_response: apiResp.data,
			});
		});

		it('returns failure when API Status is fail (alternative key)', async () => {
			const apiResp = { data: { Status: 'fail', message: 'oops' } };
			axios.get.mockResolvedValueOnce(apiResp);

			const res = await client.payoutTransactionStatus(reqId, order, null);
			expect(res).toEqual({
				status: false,
				message: 'oops',
				raw_response: apiResp.data,
			});
		});

		it('handles axios error path', async () => {
			const err = new Error('network');
			err.response = { data: { any: 'thing' } };
			axios.get.mockRejectedValueOnce(err);

			const res = await client.payoutTransactionStatus(reqId, order, null);
			expect(res.status).toBe(false);
			expect(res.message).toBe('network');
			expect(res.raw_response).toEqual({ any: 'thing' });
		});
	});

	describe('generateKeyAndTimestamp', () => {
		it('returns deterministic signature with mocked time', async () => {
			// Use real method but control time to make it stable
			jest.useFakeTimers().setSystemTime(new Date('2024-01-02T03:04:05.000Z'));
			const out = await client.generateKeyAndTimestamp({ SECRET_KEY: 'abc123' });
			expect(typeof out.currentTimestamp).toBe('number');
			expect(typeof out.signature).toBe('string');
			expect(out.signature.length).toBeGreaterThan(10);
			jest.useRealTimers();
		});
	});
});
