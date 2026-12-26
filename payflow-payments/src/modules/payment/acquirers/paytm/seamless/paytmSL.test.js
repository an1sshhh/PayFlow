jest.mock('../../../../../shared/utils/logger.js', () => ({
	logger: {
		info: jest.fn(),
		error: jest.fn(),
		debug: jest.fn(),
		warn: jest.fn(),
	},
}));

// Mock axios logger used by the SUT (so it doesn't import the real axiosLogger)
const mockAxios = {
	post: jest.fn(),
	get: jest.fn(),
	put: jest.fn(),
	delete: jest.fn(),
};
jest.mock('../../../../../shared/axios/axiosLogger.js', () => mockAxios);

// Mock Paytm checksum
jest.mock('../paytm_helper/PaytmChecksum.js', () => ({
	generateSignature: jest.fn(),
}));

// Use a Jest-safe name so it can be referenced inside jest.mock factory
const mockDelegated = {
	statusCheck: jest.fn().mockResolvedValue({ delegated: 'status' }),
	webhook: jest.fn().mockResolvedValue({ delegated: 'webhook' }),
	createQRTransaction: jest.fn().mockResolvedValue({ delegated: 'qr' }),
};

// Mock the NSL delegate constructor
jest.mock('../nonseamless/index.js', () => ({
	PaytmNonSeamlessClient: jest.fn(() => mockDelegated),
}));

// Mock app config
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
}));

// Order model mock — the client persists failure_reason directly on createOrder failures
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn().mockResolvedValue({}),
}));

// Now load other test-time deps (pure enums/constants only)
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

// We will require the SUT only after all mocks are set:
let PaytmSeamlessClient;
let PaytmChecksum; // get the real mocked module reference
let Order; // mocked Order model reference (same isolated registry as the SUT)

describe('PaytmSeamlessClient', () => {
	const credential = {
		MID: 'MID123',
		Website: 'WEBSTAGING',
		SECRET_KEY: 'SECRET',
		API_HOST: 'securegw-stage.paytm.in',
	};

	const baseOrder = {
		_id: 'OID',
		trans_id: 'T001',
		amount: 100,
		curr_code: 'INR',
		customer_first_name: 'A',
		customer_mobile: '9999',
		customer_email: 'a@b.com',
	};

	let client;

	beforeAll(() => {
		// Ensure the SUT is loaded after mocks are in place
		jest.isolateModules(() => {
			PaytmSeamlessClient = require('./index.js').PaytmSeamlessClient;
			PaytmChecksum = require('../paytm_helper/PaytmChecksum.js');
			Order = require('../../../../../database/models/order.js');
		});
	});

	beforeEach(() => {
		client = new PaytmSeamlessClient();
		jest.clearAllMocks();

		// reset delegated mocks each test
		mockDelegated.statusCheck.mockReset().mockResolvedValue({ delegated: 'status' });
		mockDelegated.webhook.mockReset().mockResolvedValue({ delegated: 'webhook' });
		mockDelegated.createQRTransaction.mockReset().mockResolvedValue({ delegated: 'qr' });

		// reset axios mock fns
		mockAxios.post.mockReset();
		mockAxios.get.mockReset();
		mockAxios.put.mockReset();
		mockAxios.delete.mockReset();

		// reset checksum mock
		PaytmChecksum.generateSignature.mockReset();
	});

	describe('createOrder', () => {
		it('processes WALLET payment successfully', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'WL' } };

			PaytmChecksum.generateSignature.mockResolvedValue('SIG1');
			// _generateHash axios call (initiateTransaction)
			mockAxios.post.mockResolvedValueOnce({
				data: {
					body: {
						resultInfo: { resultCode: '0000' },
						txnToken: 'TOK123', // <-- move here
					},
				},
			});

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(true);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.SUCCESS);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.form).toEqual(
				expect.objectContaining({ mid: credential.MID, orderId: order.trans_id, txnToken: 'TOK123' })
			);
			expect(res.action_url).toContain('/theia/api/v1/showPaymentPage');
			// ensure initiateTransaction was hit
			expect(mockAxios.post).toHaveBeenCalledTimes(1);
		});

		it('fails when hash generation throws', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: { card_type: 'CC', card_number: '4111111111111111', card_cvv: '123', exp_date: '12/25' },
				},
			};

			PaytmChecksum.generateSignature.mockRejectedValue(new Error('hash fail'));

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			// no axios calls should be made if hash failed
			expect(mockAxios.post).not.toHaveBeenCalled();
		});

		it('handles payment API failure after hash', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: { card_type: 'CC', card_number: '4111111111111111', card_cvv: '123', exp_date: '12/25' },
				},
			};

			PaytmChecksum.generateSignature.mockResolvedValue('SIG');

			// initiateTransaction -> success
			mockAxios.post.mockResolvedValueOnce({
				data: { body: { resultInfo: { resultCode: '0000' }, body: { txnToken: 'TOK' } } },
			});
			// processTransaction -> failure, with txnInfo.RESPMSG used by code
			mockAxios.post.mockResolvedValueOnce({
				data: { body: { resultInfo: { resultCode: '1001' }, txnInfo: { RESPMSG: 'Some failure' } } },
			});

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.type).toBe(viewTypes.ERROR_FORM);
			expect(res.form.message).toBe('Some failure');
			expect(mockAxios.post).toHaveBeenCalledTimes(2);
		});

		it('processes CARD payment successfully (redirect form)', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: { card_type: 'CC', card_number: '4111111111111111', card_cvv: '123', exp_date: '12/25' },
				},
			};

			PaytmChecksum.generateSignature.mockResolvedValue('SIG');

			// initiateTransaction
			mockAxios.post.mockResolvedValueOnce({
				data: { body: { resultInfo: { resultCode: '0000' }, body: { txnToken: 'TOK' } } },
			});
			// processTransaction
			mockAxios.post.mockResolvedValueOnce({
				data: {
					body: {
						resultInfo: { resultCode: '0000' },
						bankForm: {
							pageType: 'redirect',
							redirectForm: {
								type: 'POST',
								actionUrl: 'https://redirect',
								content: { txnToken: 'TOK', txnAmount: '100.00' },
							},
						},
					},
				},
			});

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(true);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.SUCCESS);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://redirect');
			expect(mockAxios.post).toHaveBeenCalledTimes(2);
		});

		it('classifies a processTransaction decline (txnInfo) as ACQUIRER and persists failure_reason', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: { card_type: 'CC', card_number: '4111111111111111', card_cvv: '123', exp_date: '12/25' },
				},
			};

			PaytmChecksum.generateSignature.mockResolvedValue('SIG');
			// initiateTransaction -> success
			mockAxios.post.mockResolvedValueOnce({
				data: { body: { resultInfo: { resultCode: '0000' }, txnToken: 'TOK' } },
			});
			// processTransaction -> genuine decline with txnInfo RESPCODE/RESPMSG
			mockAxios.post.mockResolvedValueOnce({
				data: {
					body: {
						resultInfo: { resultCode: '1001' },
						txnInfo: { STATUS: 'TXN_FAILURE', RESPCODE: '227', RESPMSG: 'Your payment has been declined by your bank' },
					},
				},
			});

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('227');
			expect(res.failure_message).toBe('Your payment has been declined by your bank');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '227',
						message: 'Your payment has been declined by your bank',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a customer cancellation (txnInfo RESPCODE 141) as USER', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: { card_type: 'CC', card_number: '4111111111111111', card_cvv: '123', exp_date: '12/25' },
				},
			};

			PaytmChecksum.generateSignature.mockResolvedValue('SIG');
			mockAxios.post.mockResolvedValueOnce({
				data: { body: { resultInfo: { resultCode: '0000' }, txnToken: 'TOK' } },
			});
			mockAxios.post.mockResolvedValueOnce({
				data: {
					body: {
						resultInfo: { resultCode: '1001' },
						txnInfo: { STATUS: 'TXN_FAILURE', RESPCODE: '141', RESPMSG: 'Transaction cancelled by user' },
					},
				},
			});

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('USER');
			expect(res.failure_code).toBe('141');
			expect(res.failure_message).toBe('Transaction cancelled by user');
		});

		it('classifies an initiateTransaction rejection (resultInfo) as ACQUIRER', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: { card_type: 'CC', card_number: '4111111111111111', card_cvv: '123', exp_date: '12/25' },
				},
			};

			PaytmChecksum.generateSignature.mockResolvedValue('SIG');
			// initiateTransaction -> non-0000 result
			mockAxios.post.mockResolvedValueOnce({
				data: { body: { resultInfo: { resultCode: '2005', resultMsg: 'Checksum provided is invalid' } } },
			});

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.message).toBe('Failed to generate transaction token');
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('2005');
			expect(res.failure_message).toBe('Checksum provided is invalid');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '2005',
						message: 'Checksum provided is invalid',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies a network/exception hash failure (no acquirer body) as OUR_END', async () => {
			const order = {
				...baseOrder,
				payment_method_details: {
					type: 'CARD',
					card_details: { card_type: 'CC', card_number: '4111111111111111', card_cvv: '123', exp_date: '12/25' },
				},
			};

			PaytmChecksum.generateSignature.mockRejectedValue(new Error('hash fail'));

			const res = await client.createOrder(order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBeNull();
			expect(res.failure_message).toBe('hash fail');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});
	});

	describe('statusCheck', () => {
		it('returns timeout result when args.req.query.timeout === "true"', async () => {
			const res = await client.statusCheck(baseOrder, credential, { req: { query: { timeout: 'true' } } });
			expect(res.status).toBe(true);
			expect(res.step).toBe(Steps.statusCheck);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
			expect(res.status_code).toBe('TXN_FAILURE');
			expect(res.message).toBe('Timeout');
			// Timeout is a terminal failure caused by the customer not completing payment
			expect(res.failure_source).toBe('USER');
			expect(res.failure_code).toBe('TIMEOUT');
			expect(res.failure_step).toBe('AUTHORIZATION');
		});

		it('delegates to Paytm NSL statusCheck', async () => {
			const res = await client.statusCheck(baseOrder, credential);
			expect(mockDelegated.statusCheck).toHaveBeenCalledWith(baseOrder, credential);
			expect(res).toEqual({ delegated: 'status' });
		});

		it('handles delegated error gracefully', async () => {
			mockDelegated.statusCheck.mockRejectedValueOnce(new Error('fail'));
			const res = await client.statusCheck(baseOrder, credential);
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.statusCheck);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
		});
	});

	describe('webhook', () => {
		it('delegates to Paytm NSL webhook', async () => {
			const hook = { x: 1 };
			const res = await client.webhook(hook, credential);
			expect(mockDelegated.webhook).toHaveBeenCalledWith(hook, credential);
			expect(res).toEqual({ delegated: 'webhook' });
		});

		it('handles delegated webhook error', async () => {
			mockDelegated.webhook.mockRejectedValueOnce(new Error('webhook fail'));
			const res = await client.webhook({}, credential);
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.webhook);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
		});
	});

	describe('createQRTransaction', () => {
		it('delegates to Paytm NSL createQRTransaction', async () => {
			const res = await client.createQRTransaction(baseOrder, {}, credential);
			expect(mockDelegated.createQRTransaction).toHaveBeenCalledWith(baseOrder, {}, credential);
			expect(res).toEqual({ delegated: 'qr' });
		});

		it('handles delegated QR error', async () => {
			mockDelegated.createQRTransaction.mockRejectedValueOnce(new Error('qr fail'));
			const res = await client.createQRTransaction(baseOrder, {}, credential);
			expect(res.status).toBe(false);
			expect(res.step).toBe(Steps.createOrder);
			expect(res.stepStatus).toBe(StepStatus.FAILED);
		});
	});
});
