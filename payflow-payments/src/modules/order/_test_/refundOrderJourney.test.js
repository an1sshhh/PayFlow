/**
 * Test: OrderJourney entries are created during refund lifecycle
 * VP-3132: Order Journey Does Not Display Refund and Partial Refund Transaction Lifecycle
 */

// Mock everything that service.js imports before requiring the module
jest.mock('../../../database/models/orderJourney.js', () => {
	return jest.fn().mockImplementation((data) => ({
		...data,
		save: jest.fn().mockResolvedValue(data),
	}));
});

jest.mock('../../../database/models/order.js', () => {
	const mockOrder = jest.fn().mockImplementation((data) => ({
		...data,
		save: jest.fn().mockResolvedValue(data),
	}));
	mockOrder.findOne = jest.fn();
	mockOrder.findByIdAndUpdate = jest.fn();
	mockOrder.updateOne = jest.fn().mockResolvedValue({});
	return mockOrder;
});

jest.mock('../../../database/models/acquirer.js', () => ({
	findById: jest.fn(),
}));

jest.mock('../../../database/models/refundModel', () => {
	const mockRefund = jest.fn().mockImplementation((data) => ({
		...data,
		_id: 'mock-refund-id',
		createdAt: new Date('2026-08-04T10:00:00Z'),
		save: jest.fn().mockResolvedValue({
			_id: 'mock-refund-id',
			createdAt: new Date('2026-08-04T10:00:00Z'),
			...data,
		}),
	}));
	mockRefund.find = jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
	mockRefund.aggregate = jest.fn().mockResolvedValue([]);
	return mockRefund;
});

jest.mock('../../../database/models/statusCode.js', () => ({
	findOne: jest.fn(),
}));

jest.mock('../../../database/models/xlsPoints.js', () => ({
	findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
	updateOne: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../payment/acquirers/AcquirerFactory.js', () => ({
	AcquirerFactory: {
		getClient: jest.fn(),
	},
}));

// Mock all other service.js dependencies that aren't relevant to refund tests
jest.mock('../utils.js', () => ({
	convertCurrency: jest.fn(),
	attachWhitelabelName: jest.fn(),
	encryptData: jest.fn(),
	buildResponse: jest.fn(),
	buildStatusResponse: jest.fn(),
	validateOrderExists: jest.fn(),
	processCardAndOrderData: jest.fn(),
	validateMerchantAndCustomer: jest.fn(),
	buildAcquirerCandidates: jest.fn(),
	processAcquirers: jest.fn(),
	createSeamlessOrderRecord: jest.fn(),
	handleCardAndRecurringSave: jest.fn(),
	buildProcessOrderResponse: jest.fn(),
}));

jest.mock('../../../config.js', () => ({
	currencyConfig: { code: 'AED' },
	appUrl: 'http://localhost:3000',
	encrypt_password: 'test-key',
	environment: 'SIT',
}));

jest.mock('../../../database/dbo/orderDBO.js', () => ({}));
jest.mock('../../../database/models/banks.js', () => ({}));
jest.mock('../../../database/models/binlist.js', () => ({}));
jest.mock('../../../database/models/card_token_audit.js', () => jest.fn());
jest.mock('../../../database/models/config_settings.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../database/models/customer.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../database/models/customerCard.js', () => ({}));
jest.mock('../../../database/models/merchant.js', () => ({ findOne: jest.fn(), findById: jest.fn() }));
jest.mock('../../../database/models/merchantBinMapping.js', () => ({}));
jest.mock('../../../database/models/mrt_card_token_details.js', () => ({}));
jest.mock('../../../database/models/mst_card_token_details.js', () => ({}));
jest.mock('../../../database/models/reconMrtTransactions.js', () => jest.fn());
jest.mock('../../../database/models/reconTxnLogs.js', () => jest.fn());
jest.mock('../../../database/models/seamlessOrder.js', () => ({}));
jest.mock('../../../database/models/utrModel.js', () => ({}));
jest.mock('../../../database/models/wallets.js', () => ({}));
jest.mock('../../../database/models/xlsCardDetails.js', () => ({}));
jest.mock('../../../schema/reconTxn.js', () => ({ reconItemSchema: {} }));
jest.mock('../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../shared/loggers/types.js', () => ({
	extraLoggerTypes: { REFUND_ERROR: 'REFUND_ERROR' },
	logType: { error: 'error' },
}));
jest.mock('../../../shared/utils/binEvaluator.js', () => ({ evaluateBin: jest.fn() }));
jest.mock('../../../shared/utils/binLookup.js', () => ({ lookupBinRange: jest.fn() }));
jest.mock('../../../shared/utils/cardSchemeValidator.js', () => ({ validateCardScheme: jest.fn() }));
jest.mock('../../../shared/utils/common.js', () => ({
	formatTimestamp: jest.fn().mockReturnValue('2026-08-04 10:00:00'),
}));
jest.mock('../../../shared/utils/encrypt.js', () => ({ decryptLegacy: jest.fn() }));
jest.mock('../../../shared/utils/imap/index.js', () => ({}));
jest.mock('../../../shared/utils/index.js', () => ({
	isValidMongoId: jest.fn().mockReturnValue(true),
	decrypt: jest.fn(),
	maskCardNumber: jest.fn(),
	isValidStatusUpdate: jest.fn().mockReturnValue(true),
	encrypt: jest.fn(),
}));
jest.mock('../../../shared/utils/logger.js', () => ({
	extraLogger: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../shared/utils/schema.js', () => ({ formatZodErrors: jest.fn() }));
jest.mock('../../../types/enums/extraLogger.js', () => ({
	REFUND_ERROR: 'REFUND_ERROR',
}));
jest.mock('../../../types/enums/httpStatusCode.js', () => ({
	HttpStatus: {
		OK: 200,
		BAD_REQUEST: 400,
		NOT_FOUND: 404,
		FORBIDDEN: 403,
		INTERNAL_SERVER_ERROR: 500,
		UNPROCESSABLE_ENTITY: 422,
		BAD_GATEWAY: 502,
	},
	HttpStatusMessages: {
		200: 'OK',
		400: 'Bad Request',
		404: 'Not Found',
		500: 'Internal Server Error',
	},
}));
jest.mock('../../../types/stepStatus.js', () => ({
	StepStatus: {
		ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
		REFUND_FAILED: 'REFUND_FAILED',
		REFUND_CREATED: 'REFUND_CREATED',
		REFUND_AMOUNT_EXCEEDS: 'REFUND_AMOUNT_EXCEEDS',
		REFUND_AMOUNT_INVALID: 'REFUND_AMOUNT_INVALID',
		REFUND_AMOUNT_REQUIRED: 'REFUND_AMOUNT_REQUIRED',
		REFUND_NOT_AVAILABLE: 'REFUND_NOT_AVAILABLE',
		ACQ_TYPE_INVALID: 'ACQ_TYPE_INVALID',
		ACQ_MODE_INVALID: 'ACQ_MODE_INVALID',
		STATUS_MAPPING_FAILED: 'STATUS_MAPPING_FAILED',
		ORDER_STATE_INVALID: 'ORDER_STATE_INVALID',
		REFUND_ID_DUPLICATE: 'REFUND_ID_DUPLICATE',
		CANCEL_POINTS_EXCEEDS: 'CANCEL_POINTS_EXCEEDS',
		REFUND_AMOUNT_NEGATIVE: 'REFUND_AMOUNT_NEGATIVE',
		cancel_points_EXCEEDS: 'cancel_points_EXCEEDS',
	},
}));
jest.mock('../../payment/acquirers/acqNames.js', () => ({ Steps: {} }));
jest.mock('../../payment/service.js', () => ({ captureOrder: jest.fn() }));
jest.mock('../../payment/types.js', () => ({ viewTypes: {} }));
jest.mock('../../payment/util.js', () => ({
	onPageVelocityCheck: jest.fn(),
	analyzeRiskScore: jest.fn(),
	trapBlockedRequest: jest.fn(),
	validateMerchantCaptureRequest: jest.fn(),
	validateBinRangeRestriction: jest.fn(),
	validateCardRestriction: jest.fn(),
	rule_engine: jest.fn(),
}));

// Now require the module under test
const OrderJourney = require('../../../database/models/orderJourney.js');
const Order = require('../../../database/models/order.js');
const Acquirer = require('../../../database/models/acquirer.js');
const StatusCode = require('../../../database/models/statusCode.js');
const { AcquirerFactory } = require('../../payment/acquirers/AcquirerFactory.js');
const {
	refundOrderv12Service,
	refundOrderv11Service,
	refundOrderv1Service,
	refundOrderService,
} = require('../service.js');
const XlsPoints = require('../../../database/models/xlsPoints.js');

const MOCK_ORDER = {
	_id: 'order-123',
	trans_id: 'TXN-001',
	amount: 10000,
	status: 'CAPTURED',
	curr_code: 'AED',
	acquirer_id: 'acq-001',
	acquirer_name: 'TestAcq',
	acquirer_info: { key: 'test' },
	merchant: { id: 'merchant-001', mid: 'MID001' },
	refunded_amount: 0,
	createdAt: new Date('2026-08-01T10:00:00Z'),
};

const MOCK_ACQUIRER = {
	_id: 'acq-001',
	type: 'testacq.seamless',
	name: 'TestAcquirer',
	status_mapping: [
		{ aqcode: 'REFUND_SUCCESS', code: 'RF_SUCCESS' },
		{ aqcode: 'REFUND_FAILED', code: 'RF_FAILED' },
	],
};

const mockRefundClient = {
	refund: jest.fn(),
};

describe('VP-3132: Refund OrderJourney Entries', () => {
	beforeEach(() => {
		jest.clearAllMocks();
		AcquirerFactory.getClient.mockReturnValue(mockRefundClient);
	});

	describe('refundOrderService with redeemed points the acquirer did not return', () => {
		it.each([
			['tells the merchant and leaves IsCancel alone', '100 redeemed points were not returned', false],
			['marks the points record as before without a note', undefined, true],
		])('%s', async (_name, points_note, marksCancel) => {
			Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue({ ...MOCK_ORDER, prev_amount: 20000 }) });
			Order.findByIdAndUpdate.mockResolvedValue({ ...MOCK_ORDER });
			Acquirer.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(MOCK_ACQUIRER) });
			XlsPoints.findOne.mockReturnValueOnce({
				lean: jest.fn().mockResolvedValue({ used: 100, pointValue: 100, cancel_points: 0, remaining_cancel_points: 100 }),
			});
			mockRefundClient.refund.mockResolvedValue({ success: true, status_code: 'PARTIAL_REFUNDED', points_note });

			const result = await refundOrderService(
				{ transaction_id: 'TXN-001', amount: 10000, merchant: { id: 'merchant-001' } },
				'req-123'
			);

			expect(result.success).toBe(true);
			expect(result.message.includes('not returned')).toBe(!marksCancel);
			expect('IsCancel' in XlsPoints.updateOne.mock.calls[0][1].$set).toBe(marksCancel);
		});
	});

	describe('refundOrderv12Service', () => {
		beforeEach(() => {
			Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue({ ...MOCK_ORDER }) });
			Acquirer.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue({ type: 'testacq.seamless', name: 'TestAcquirer' }) });
		});

		it('should create OrderJourney entries for successful full refund', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: true,
				status_code: 'REFUND_SUCCESS',
				message: 'Refund processed',
			});
			Order.updateOne.mockResolvedValue({});

			const result = await refundOrderv12Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			expect(result.success).toBe(true);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Initiated')]));
			expect(journeyTitles).toEqual(expect.arrayContaining([
				expect.stringContaining('Refund Request Sent to'),
			]));
			expect(journeyTitles).toEqual(expect.arrayContaining([
				expect.stringContaining('Refund Response Received from'),
			]));
			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Completed')]));
		});

		it('should create OrderJourney entries for successful partial refund', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: true,
				status_code: 'REFUND_SUCCESS',
				message: 'Refund processed',
			});
			Order.updateOne.mockResolvedValue({});

			const result = await refundOrderv12Service(
				{ transaction_id: 'TXN-001', amount: 5000 },
				'req-123'
			);

			expect(result.success).toBe(true);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Initiated')]));
			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Partial Refund Completed')]));
		});

		it('should create OrderJourney entries for failed refund', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: false,
				status_code: 'REFUND_FAILED',
				message: 'Insufficient funds',
			});

			const result = await refundOrderv12Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			expect(result.success).toBe(false);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Initiated')]));
			expect(journeyTitles).toContain('Refund Failed');

			// Verify failure_reason only on the final "Refund Failed" entry
			const failedCall = journeyCalls.find((call) => call[0].title === 'Refund Failed');
			expect(failedCall[0].failure_reason).toBeDefined();
			expect(failedCall[0].failure_reason.source).toBe('ACQUIRER');
		});

		it('should create Refund Pending journey entry for pending refund', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: true,
				status_code: 'REFUND_PENDING',
				message: 'Refund pending',
			});
			Order.updateOne.mockResolvedValue({});

			await refundOrderv12Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Pending')]));
		});

		it('should not fail refund if OrderJourney save throws', async () => {
			OrderJourney.mockImplementation((data) => ({
				...data,
				save: jest.fn().mockRejectedValue(new Error('DB connection failed')),
			}));

			mockRefundClient.refund.mockResolvedValue({
				success: true,
				status_code: 'REFUND_SUCCESS',
				message: 'Refund processed',
			});
			Order.updateOne.mockResolvedValue({});

			const result = await refundOrderv12Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			// Refund should still succeed even if journey logging fails
			expect(result.success).toBe(true);
		});
	});

	describe('refundOrderv11Service', () => {
		beforeEach(() => {
			Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue({ ...MOCK_ORDER }) });
			Acquirer.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(MOCK_ACQUIRER) });
			StatusCode.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({
					code: 'RF_SUCCESS',
					abbreviation: 'REFUNDED',
					message: 'Refunded',
				}),
			});
			Order.updateOne.mockResolvedValue({});
		});

		it('should create OrderJourney entries for successful refund', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: true,
				status_code: 'REFUND_SUCCESS',
				message: 'Refund processed',
				refundid: 'RF-001',
			});

			const result = await refundOrderv11Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			expect(result.success).toBe(true);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Initiated')]));
			expect(journeyTitles).toEqual(expect.arrayContaining([
				expect.stringContaining('Refund Request Sent to'),
			]));
			expect(journeyTitles).toEqual(expect.arrayContaining([
				expect.stringContaining('Refund Response Received from'),
			]));
			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Completed')]));
		});

		it('should create Refund Failed journey entry when acquirer returns failure', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: false,
				status_code: 'DECLINED',
				message: 'Card expired',
			});

			const result = await refundOrderv11Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			expect(result.success).toBe(false);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Initiated')]));
			expect(journeyTitles).toContain('Refund Failed');

			// Verify failure_reason
			const failedCall = journeyCalls.find((call) => call[0].title === 'Refund Failed');
			expect(failedCall[0].failure_reason).toEqual({
				source: 'ACQUIRER',
				code: 'DECLINED',
				message: 'Card expired',
				step: 'REFUND',
			});
		});
	});

	describe('refundOrderv1Service', () => {
		beforeEach(() => {
			Order.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue({ ...MOCK_ORDER }) });
			Acquirer.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(MOCK_ACQUIRER) });
			StatusCode.findOne.mockReturnValue({
				lean: jest.fn().mockResolvedValue({
					code: 'RF_SUCCESS',
					abbreviation: 'REFUNDED',
					message: 'Refunded',
				}),
			});
			Order.updateOne.mockResolvedValue({});
		});

		it('should create OrderJourney entries for successful refund', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: true,
				status_code: 'REFUND_SUCCESS',
				message: 'Refund processed',
				refundid: 'RF-001',
			});

			const result = await refundOrderv1Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			expect(result.success).toBe(true);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Initiated')]));
			expect(journeyTitles).toEqual(expect.arrayContaining([
				expect.stringContaining('Refund Request Sent to'),
			]));
			expect(journeyTitles).toEqual(expect.arrayContaining([
				expect.stringContaining('Refund Response Received from'),
			]));
			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Completed')]));
		});

		it('should create Refund Failed journey entry when acquirer returns failure', async () => {
			mockRefundClient.refund.mockResolvedValue({
				success: false,
				status_code: 'ERROR',
				message: 'Acquirer timeout',
			});

			const result = await refundOrderv1Service(
				{ transaction_id: 'TXN-001', amount: 10000 },
				'req-123'
			);

			expect(result.success).toBe(false);

			const journeyCalls = OrderJourney.mock.calls;
			const journeyTitles = journeyCalls.map((call) => call[0].title);

			expect(journeyTitles).toEqual(expect.arrayContaining([expect.stringContaining('Refund Initiated')]));
			expect(journeyTitles).toContain('Refund Failed');
		});
	});
});
