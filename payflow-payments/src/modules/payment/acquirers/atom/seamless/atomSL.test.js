const { parseStringPromise } = require('xml2js');

const { AtomSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('xml2js', () => ({
	parseStringPromise: jest.fn(),
}));

describe('AtomSeamlessClient', () => {
	let client;
	const reqId = 'REQ-ATOM';

	const credential = {
		URL: 'https://atom.example.com/',
		LOGIN_ID: 'login123',
		PASSWORD: 'pass123',
		PRODUCT_ID: 'PROD1',
		REQUEST_HASH_KEY: 'hashkey',
		ENC_REQUEST_KEY: 'encryption-key-32bytes-min-please',
		REQUEST_IV_SALT: 'salt-iv-value',
	};

	const merchantInfo = {
		services: {
			banks: {
				methods: {
					HDFC: { mopcode: 'HDFC123' },
				},
			},
			wallets: {
				methods: {
					PAYTM: { mopcode: 'PAYTM9' },
				},
			},
		},
	};

	const orderUPI = {
		_id: 'OID1',
		trans_id: 'T-ATOM-1',
		amount: 123.45,
		curr_code: 'inr',
		customer_first_name: 'Alice',
		customer_email: 'alice@example.com',
		customer_mobile: '9999999999',
		payment_method_details: {
			type: 'UPI',
			upi: { vpa: 'alice@upi' },
		},
	};

	beforeEach(() => {
		client = new AtomSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	//
	// createOrder
	//
	describe('createOrder', () => {
		it('returns POST_FORM with encrypted URL for UPI', async () => {
			const res = await client.createOrder(reqId, orderUPI, merchantInfo, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.POST_FORM);
			expect(res.render_data.method).toBe('GET');
			expect(res.render_data.form_fields).toEqual({});
			// action_url should look like: `${credential.URL}epi/fts?login=${credential.LOGIN_ID}&encdata=<hex>`
			expect(res.render_data.action_url).toMatch(
				new RegExp(
					`^${credential.URL.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}epi/fts\\?login=${credential.LOGIN_ID}&encdata=[0-9a-fA-F]+$`
				)
			);
		});

		it('handles errors and returns error render payload', async () => {
			// Cause an error inside createOrder by removing payment_method_details
			const badOrder = { ...orderUPI };
			delete badOrder.payment_method_details;

			const res = await client.createOrder(reqId, badOrder, merchantInfo, credential);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(typeof res.render_data.message).toBe('string');
		});

		it('persists OUR_END failure_reason and returns flat failure fields on exception', async () => {
			const badOrder = { ...orderUPI };
			delete badOrder.payment_method_details;

			const res = await client.createOrder(reqId, badOrder, merchantInfo, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(typeof res.failure_message).toBe('string');
			expect(res.failure_step).toBe('CREATE_ORDER');

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: badOrder._id },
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

		it('still returns the error payload when the failure_reason DB write fails', async () => {
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));
			const badOrder = { ...orderUPI };
			delete badOrder.payment_method_details;

			const res = await client.createOrder(reqId, badOrder, merchantInfo, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.render_data.view_name).toBe('error');
		});
	});

	//
	// statusCheck
	//
	describe('statusCheck', () => {
		const order = {
			trans_id: 'T-ATOM-2',
			amount: 500,
			curr_code: 'INR',
		};

		it('parses XML and returns normalized success payload', async () => {
			axios.get.mockResolvedValue({ data: '<xml>ignored</xml>' });
			parseStringPromise.mockResolvedValue({
				transaction: {
					$: {
						sabPaisaRespCode: '00',
						clientTxnId: 'CL-1',
						paymentMode: 'UPI',
						txnId: 'TXN-XYZ',
						status: 'SUCCESS',
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				expect.stringMatching(
					new RegExp(
						`^${credential.URL.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}paynetz\\/vftsv2\\?login=${credential.LOGIN_ID}&encdata=[0-9a-fA-F]+$`
					)
				)
			);
			expect(parseStringPromise).toHaveBeenCalledWith('<xml>ignored</xml>', { explicitArray: false });

			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: '00',
					payment_ref: 'CL-1',
					payment_type: 'UPI',
					payment_id: 'TXN-XYZ',
					message: 'SUCCESS',
				})
			);
			expect(res.data.raw_response).toBeTruthy();
			// Success responses must never carry failure_* fields (generic layer
			// clears failure_reason on terminal success).
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('emits ACQUIRER failure fields for a FAILED status', async () => {
			axios.get.mockResolvedValue({ data: '<xml>ignored</xml>' });
			parseStringPromise.mockResolvedValue({
				transaction: {
					$: {
						sabPaisaRespCode: '51',
						clientTxnId: 'CL-2',
						paymentMode: 'NB',
						txnId: 'TXN-FAIL',
						status: 'FAILED',
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('51');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('FAILED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps an aborted/cancelled status to USER', async () => {
			axios.get.mockResolvedValue({ data: '<xml>ignored</xml>' });
			parseStringPromise.mockResolvedValue({
				transaction: {
					$: {
						sabPaisaRespCode: '0200',
						clientTxnId: 'CL-3',
						paymentMode: 'UPI',
						txnId: 'TXN-ABORT',
						status: 'ABORTED',
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_code).toBe('0200');
			expect(res.data.failure_message).toBe('ABORTED');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('maps an OTP/authentication failure to step 3DS', async () => {
			axios.get.mockResolvedValue({ data: '<xml>ignored</xml>' });
			parseStringPromise.mockResolvedValue({
				transaction: {
					$: {
						sabPaisaRespCode: '83',
						clientTxnId: 'CL-4',
						paymentMode: 'NB',
						txnId: 'TXN-OTP',
						status: 'OTP AUTHENTICATION FAILED',
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('83');
			expect(res.data.failure_message).toBe('OTP AUTHENTICATION FAILED');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('does not emit failure fields on a pending status', async () => {
			axios.get.mockResolvedValue({ data: '<xml>ignored</xml>' });
			parseStringPromise.mockResolvedValue({
				transaction: {
					$: {
						sabPaisaRespCode: '0999',
						clientTxnId: 'CL-5',
						paymentMode: 'NB',
						txnId: 'TXN-PEND',
						status: 'PENDING',
					},
				},
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('returns failure on axios error', async () => {
			axios.get.mockRejectedValue(new Error('network down'));

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('network down');
		});

		it('returns failure on XML parse error', async () => {
			axios.get.mockResolvedValue({ data: '<badxml>' });
			parseStringPromise.mockRejectedValue(new Error('bad xml'));

			const res = await client.statusCheck(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('bad xml');
		});
	});
});
