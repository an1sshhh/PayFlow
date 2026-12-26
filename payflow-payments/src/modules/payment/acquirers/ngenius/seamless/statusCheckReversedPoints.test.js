/**
 * Regression: full-points ENBD order (100 minor units = 1 AED card auth, rest paid in points).
 *
 * After the points are redeemed the 1 AED auth is cancelled, so NGenius reports the payment as REVERSED.
 * That must still be CAPTURED. The REVERSED -> CAPTURED/PARTIALLY_REFUNDED/REVERSED decision reads
 * `numberofpointsredeemed` / `remaining_cancel_points` from the xlsPoints record.
 *
 * The callback passes `order.xlsPointsData` that it read BEFORE statusCheck ran, so it can be a stale,
 * pre-redemption copy (no `numberofpointsredeemed`). statusCheck must therefore re-read the record when
 * NGenius says REVERSED, instead of deciding on the caller's snapshot.
 */
const { NgeniusSeamlessClient } = require('./index.js');
const XlsPoints = require('../../../../../database/models/xlsPoints.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
	environment: 'SIT',
	ngeniusSdkUrl: 'https://sdk.example',
}));
jest.mock('../../../../../database/models/merchant.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn().mockResolvedValue({}) }));
jest.mock('../../../../../database/models/orderLogs.js', () => ({}));
jest.mock('../../../../../database/models/refundModel.js', () => ({}));
jest.mock('../../../../../database/models/xlsPoints.js', () => ({
	findOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
	updateOne: jest.fn(),
}));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => {
	const fn = jest.fn();
	fn.post = jest.fn();
	fn.get = jest.fn();
	return fn;
});
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: (amt) => amt * 100 }));
jest.mock('../../../../../shared/utils/logger.js', () => ({ extraLogger: jest.fn().mockResolvedValue() }));
jest.mock('../../../../NiWrapper/service.js', () => ({
	pointsRedeemService: jest.fn(),
	cancelRedemptionService: jest.fn(),
}));
jest.mock('../../../../payment/util.js', () => ({ decryptCardDetails: jest.fn() }));

const credential = { BASE_URL: 'https://ni.example', OUTLET_REF: 'OUTLET-1' };

// What the callback read at its start: the "Pay clicked" record, before the redeem was saved.
const staleSnapshot = {
	orderId: 'OID-1',
	used: 500,
	ratio: 1,
	conversionType: 'POINT_TO_CASH',
	IsRedeem: false,
	IsRedeemProcessing: false,
	IsCancel: false,
	cancel_points: 0,
	remaining_cancel_points: null,
};

// The same record once the redeem succeeded (this is what the webhooks read fresh).
const settledRecord = {
	...staleSnapshot,
	IsRedeem: true,
	numberofpointsredeemed: 500,
	remaining_cancel_points: 500,
};

const buildOrder = (overrides = {}) => ({
	_id: 'OID-1',
	trans_id: 'enbdc4186303',
	status: 'PURCHASED',
	amount: 100,
	prev_amount: 50000,
	curr_code: 'AED',
	acquirer_transaction_id: 'ACQ-ORDER-1',
	temp_order_id: 'PAY-1',
	merchantInfo: { dummyCardNo: '4111111111111111' },
	xlsPointsData: staleSnapshot,
	_callerSource: 'CALLBACK',
	...overrides,
});

const ngeniusResponse = (state) => ({
	data: {
		reference: 'ACQ-ORDER-1',
		_embedded: {
			payment: [
				{
					state,
					merchantOrderReference: 'enbdc4186303',
					paymentMethod: { name: 'VISA' },
					authResponse: {},
					amount: { value: 100 },
					_links: {},
				},
			],
		},
	},
});

// XlsPoints.findOne(...).lean() resolves to `doc` (or rejects when `doc` is an Error).
const dbReturns = (doc) => ({
	lean: () => (doc instanceof Error ? Promise.reject(doc) : Promise.resolve(doc)),
});

describe('NgeniusSeamlessClient.statusCheck — REVERSED after the 1 AED points auto-refund', () => {
	let client;

	beforeEach(() => {
		jest.clearAllMocks();
		client = new NgeniusSeamlessClient();
		jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } });
		// The redeem lock cannot be claimed: the redemption is already settled.
		XlsPoints.findOneAndUpdate.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
	});

	const run = async (order, nGeniusState) => {
		axios.get.mockResolvedValue(ngeniusResponse(nGeniusState));
		return client.statusCheck('REQ-1', order, credential, { body: {} });
	};

	it('returns CAPTURED when the callback holds a stale snapshot but the redeem is already saved', async () => {
		XlsPoints.findOne.mockReturnValue(dbReturns(settledRecord));

		const result = await run(buildOrder(), 'REVERSED');

		expect(result.success).toBe(true);
		expect(result.data.status_code).toBe('CAPTURED');
		expect(XlsPoints.findOne).toHaveBeenCalledWith({ orderId: 'OID-1' });
	});

	it('still returns CAPTURED when the caller already passed the settled record', async () => {
		XlsPoints.findOne.mockReturnValue(dbReturns(settledRecord));

		const result = await run(buildOrder({ xlsPointsData: settledRecord }), 'REVERSED');

		expect(result.data.status_code).toBe('CAPTURED');
	});

	it('returns PARTIALLY_REFUNDED for a genuine partial points cancel (fresh record decides)', async () => {
		XlsPoints.findOne.mockReturnValue(
			dbReturns({ ...settledRecord, remaining_cancel_points: 200, cancel_points: 300 })
		);

		const result = await run(buildOrder(), 'REVERSED');

		expect(result.data.status_code).toBe('PARTIALLY_REFUNDED');
	});

	it('returns REVERSED once all redeemed points were cancelled (fresh record decides)', async () => {
		XlsPoints.findOne.mockReturnValue(
			dbReturns({ ...settledRecord, remaining_cancel_points: 0, cancel_points: 500, IsCancel: true })
		);

		const result = await run(buildOrder(), 'REVERSED');

		expect(result.data.status_code).toBe('REVERSED');
	});

	// Only the first findOne is the re-read; later ones belong to the redeem block and read the settled record.
	it('falls back to the caller snapshot, without throwing, when the re-read fails', async () => {
		jest.spyOn(console, 'error').mockImplementation(() => {});
		XlsPoints.findOne.mockReturnValueOnce(dbReturns(new Error('mongo down'))).mockReturnValue(dbReturns(settledRecord));

		const result = await run(buildOrder({ xlsPointsData: settledRecord }), 'REVERSED');

		expect(result.success).toBe(true);
		expect(result.data.status_code).toBe('CAPTURED');
	});

	it('falls back to the caller snapshot when the re-read finds no record', async () => {
		XlsPoints.findOne.mockReturnValueOnce(dbReturns(null)).mockReturnValue(dbReturns(settledRecord));

		const result = await run(buildOrder({ xlsPointsData: settledRecord }), 'REVERSED');

		expect(result.success).toBe(true);
		expect(result.data.status_code).toBe('CAPTURED');
	});

	it('does not re-read the points record when NGenius state is not REVERSED', async () => {
		const result = await run(buildOrder(), 'FAILED');

		expect(result.data.status_code).toBe('FAILED');
		expect(XlsPoints.findOne).not.toHaveBeenCalled();
	});

	it('does not re-read the points record for orders that are not the 1 AED points auto-refund case', async () => {
		const result = await run(buildOrder({ amount: 2500 }), 'REVERSED');

		expect(result.data.status_code).toBe('REVERSED');
		expect(XlsPoints.findOne).not.toHaveBeenCalled();
	});
});
