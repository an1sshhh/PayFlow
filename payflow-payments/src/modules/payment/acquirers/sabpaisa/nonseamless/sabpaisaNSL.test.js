jest.mock('../../../../../shared/loggers/AppLogger.js', () => {
	return function AppLogger() {
		return {
			info: jest.fn(),
			error: jest.fn(),
			warn: jest.fn(),
			debug: jest.fn(),
			child: jest.fn(function () {
				return this;
			}),
		};
	};
});

jest.mock('../../../../../shared/utils/logger.js', () => {
	const logger = {
		info: jest.fn(),
		error: jest.fn(),
		warn: jest.fn(),
		debug: jest.fn(),
		child: jest.fn(function () {
			return this;
		}),
	};
	return {
		AppLogger: function () {
			return logger;
		},
		getLogger: () => logger,
	};
});

// Axios wrapper used by the client
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	get: jest.fn(),
	post: jest.fn(),
	create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
}));

// Stable appUrl to keep redirects deterministic
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

// Order model automocked so direct failure_reason writes don't hit mongoose
jest.mock('../../../../../database/models/order.js');

const { SabpaisaNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

describe('SabpaisaNonSeamlessClient (NSL)', () => {
	let client;

	const credential = {
		URL: 'https://pay.sabpaisa.example/collect',
		Client_Code: 'CLIENT123',
		Username: 'sab_user',
		Password: 'sab_pass',
		Authentication_Key: 'secret_key',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TX-001',
		amount: 999.5,
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
		customer_first_name: 'Ada',
		customer_last_name: 'Lovelace',
		acquirer_info: {
			STATUS_URL: 'https://pay.sabpaisa.example/status',
			Client_Code: 'CLIENT123',
		},
	};

	beforeEach(() => {
		client = new SabpaisaNonSeamlessClient();
		jest.clearAllMocks();
	});

	// -----------------------------
	// createOrder
	// -----------------------------
	describe('createOrder', () => {
		it('returns REDIRECT payload with actionUrl on success (checksum ok)', async () => {
			// ensure deterministic checksum so we can assert it appears in the URL
			jest.spyOn(client, 'checksum').mockReturnValue('abc123');

			const res = await client.createOrder('REQ1', order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect'); // viewTypes.REDIRECT
			expect(res.actionUrl).toEqual(expect.stringContaining(credential.URL));
			expect(res.actionUrl).toEqual(expect.stringContaining('checkSum=abc123'));
			// zero-width/space cleanup assertion
			expect(res.actionUrl).not.toMatch(/\u200B|\s/);

			// The render_data mirrors the action URL
			expect(res.render_data).toEqual(
				expect.objectContaining({
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: res.actionUrl,
					data: { action_url: res.actionUrl },
				})
			);
			expect(res.acquirer_type).toMatch(/sabpaisa/i);
		});

		it('handles exception during URL construction (e.g., checksum throws)', async () => {
			jest.spyOn(client, 'checksum').mockImplementation(() => {
				throw new Error('boom');
			});

			const res = await client.createOrder('REQ2', order, null, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true); // code sets acquirer_down true on catch
			expect(res.message).toBe('boom');
			expect(res.render_type).toBe('render');
			expect(res.render_data).toEqual(expect.objectContaining({ view_name: 'error', errormsg: 'Create Order Failed' }));
		});
	});

	// -----------------------------
	// statusCheck
	// -----------------------------
	describe('statusCheck', () => {
		it('returns success payload on 200 with valid data', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					sabPaisaRespCode: 'SUCCESS',
					clientTxnId: order.trans_id,
					paymentMode: 'CARD',
					txnId: 'SP123',
					status: 'OK',
				},
			});

			const res = await client.statusCheck('REQ3', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				`${order.acquirer_info.STATUS_URL}?clientCode=${order.acquirer_info.Client_Code}&clientXtnId=${order.trans_id}&resultType=json`,
				expect.objectContaining({
					headers: {},
					metadata: expect.objectContaining({
						reqId: 'REQ3',
						name: expect.any(String),
					}),
				})
			);

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'SUCCESS',
					payment_ref: order.trans_id,
					payment_method: 'CARD',
					acquirer_transaction_id: 'SP123',
					message: 'OK',
					raw_response: expect.any(Object),
				})
			);
		});

		it('rejects with render error when response parsing throws (missing data)', async () => {
			// This triggers the try/catch inside the .then block
			axios.get.mockResolvedValueOnce({ data: undefined });

			await expect(client.statusCheck('REQ4', order, credential)).rejects.toEqual(
				expect.objectContaining({
					success: false,
					acquirer_down: false, // parsing error path sets false
					render_type: 'render',
					render_data: expect.objectContaining({
						view_name: 'error',
						errormsg: 'Sabpaisa Status Check Failed',
					}),
				})
			);
		});

		it('rejects with acquirer_down=true on axios network error (no response)', async () => {
			const err = new Error('Network down');
			err.isAxiosError = true; // network error indicated by axios w/o response
			// no err.response attached
			axios.get.mockRejectedValueOnce(err);

			await expect(client.statusCheck('REQ5', order, credential)).rejects.toEqual(
				expect.objectContaining({
					success: false,
					acquirer_down: true, // code uses "acquirerDown || true" resulting in true
					message: 'Network down',
					render_type: 'render',
					render_data: expect.objectContaining({
						view_name: 'error',
						errormsg: 'Sabpaisa Status Check Failed',
					}),
				})
			);
		});

		it('rejects with acquirer_down=true on axios error with response', async () => {
			const err = new Error('Bad');
			err.isAxiosError = true;
			err.response = { data: { message: 'Denied' } };
			axios.get.mockRejectedValueOnce(err);

			await expect(client.statusCheck('REQ6', order, credential)).rejects.toEqual(
				expect.objectContaining({
					success: false,
					acquirer_down: true, // due to "|| true" in implementation
					message: 'Denied',
					render_type: 'render',
				})
			);
		});
	});

	// -----------------------------
	// failure classification (failure_reason)
	// -----------------------------
	describe('failure classification', () => {
		it('adds ACQUIRER failure fields with bank message on FAILED status', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					sabPaisaRespCode: 'FAILED',
					status: 'FAILED',
					statusCode: '0300',
					bankErrorCode: '05',
					bankMessage: 'Do not honour',
					clientTxnId: order.trans_id,
					paymentMode: 'CARD',
					txnId: 'SP124',
				},
			});

			const res = await client.statusCheck('REQ7', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Do not honour');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('backfills ISO 8583 description when SabPaisa sends no message', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					sabPaisaRespCode: 'NOTPAID',
					status: 'NOTPAID',
					bankErrorCode: '51',
					clientTxnId: order.trans_id,
					txnId: 'SP125',
				},
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toMatch(/insufficient funds/i);
		});

		it('classifies ABORTED as USER', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					sabPaisaRespCode: 'ABORTED',
					status: 'ABORTED',
					sabpaisaMessage: 'Transaction aborted by user',
					clientTxnId: order.trans_id,
					txnId: 'SP126',
				},
			});

			const res = await client.statusCheck('REQ9', order, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Transaction aborted by user');
		});

		it("sets step '3DS' for authentication-related declines", async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					sabPaisaRespCode: 'FAILED',
					status: 'FAILED',
					bankErrorCode: '83',
					bankMessage: 'OTP authentication failed',
					clientTxnId: order.trans_id,
					txnId: 'SP127',
				},
			});

			const res = await client.statusCheck('REQ10', order, credential);

			expect(res.data.failure_step).toBe('3DS');
		});

		it('emits no failure fields on SUCCESS', async () => {
			axios.get.mockResolvedValueOnce({
				data: {
					sabPaisaRespCode: 'SUCCESS',
					status: 'Payment Successful',
					clientTxnId: order.trans_id,
					txnId: 'SP128',
				},
			});

			const res = await client.statusCheck('REQ11', order, credential);

			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('persists OUR_END failure_reason and returns flat fields on createOrder exception', async () => {
			jest.spyOn(client, 'checksum').mockImplementation(() => {
				throw new Error('boom');
			});

			const res = await client.createOrder('REQ12', order, null, credential);

			expect(res.success).toBe(false);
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
	});
});
