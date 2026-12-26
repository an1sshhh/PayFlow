const { customReportService } = require('./service.js');
const Order = require('../../database/models/order.js');
const RefundModel = require('../../database/models/refundModel.js');
const status_codes = require('../../database/models/statusCode.js');
const XlsPoints = require('../../database/models/xlsPoints.js');

jest.mock('../../database/models/order.js', () => ({
	aggregate: jest.fn(),
	collection: { name: 'orders' },
}));

jest.mock('../../database/models/refundModel.js', () => ({
	find: jest.fn(),
	collection: { name: 'refunds' },
}));

jest.mock('../../database/models/statusCode.js', () => ({
	find: jest.fn(),
}));

jest.mock('../../database/models/xlsPoints.js', () => ({
	find: jest.fn(),
	collection: { name: 'xlspoints' },
}));

// A valid 24-hex ObjectId string so `new mongoose.Types.ObjectId(merchantId)` succeeds.
const MERCHANT_ID = '507f1f77bcf86cd799439011';
const FROM = new Date('2026-07-01T00:00:00.000Z');
const TO = new Date('2026-07-31T23:59:59.000Z');
const NO_FILTERS = {};

/** Wire the four model queries the service issues for a given page of orders. */
function mockDb({ orders = [], statusDocs = [], xlsPoints = [], refunds = [] }) {
	Order.aggregate.mockReturnValue({ allowDiskUse: jest.fn().mockResolvedValue(orders) });
	status_codes.find.mockResolvedValue(statusDocs);
	XlsPoints.find.mockReturnValue({ lean: jest.fn().mockResolvedValue(xlsPoints) });
	RefundModel.find.mockReturnValue({
		select: jest.fn().mockReturnValue({
			sort: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(refunds) }),
		}),
	});
}

function makeOrder(overrides = {}) {
	return {
		_id: '507f1f77bcf86cd7994390aa',
		trans_id: 'TXN1',
		merchant_order_token: 'REF1',
		acquirer_id: 'ACQ1',
		status: 'CAPTURED',
		payment_type: 'CARD',
		payment_method: 'CARD',
		amount: 4000,
		prev_amount: 4000,
		curr_code: 'INR',
		supplier_message: '',
		message: 'ok',
		acquirer_type: 'razorpay.seamless',
		createdAt: new Date('2026-07-10T06:00:00.000Z'),
		...overrides,
	};
}

beforeEach(() => {
	jest.clearAllMocks();
});

describe('customReportService — refund_items', () => {
	test('attaches refund_items for a fully REFUNDED order', async () => {
		const order = makeOrder({ status: 'REFUNDED', trans_id: 'TXN_R' });
		mockDb({
			orders: [order],
			refunds: [
				{ _id: 'r1', trans_id: 'TXN_R', amount: 1000, remaining_amnt: 3000, status: 'REFUNDED' },
				{ _id: 'r2', trans_id: 'TXN_R', amount: 3000, remaining_amnt: 0, status: 'REFUNDED' },
			],
		});

		const result = await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS);

		expect(result.success).toBe(true);
		const [entry] = result.data;
		expect(entry.refund_items).toHaveLength(2);
		expect(entry.refund_items[0]).toMatchObject({ _id: 'r1', trans_id: 'TXN_R', amount: 1000 });
		// raw stored amounts (minor units) are passed through unchanged.
		expect(entry.refund_items[1].amount).toBe(3000);
	});

	test('attaches refund_items for a PARTIAL_REFUNDED order', async () => {
		mockDb({
			orders: [makeOrder({ status: 'PARTIAL_REFUNDED', trans_id: 'TXN_P' })],
			refunds: [{ _id: 'r1', trans_id: 'TXN_P', amount: 500, remaining_amnt: 3500, status: 'PARTIAL_REFUNDED' }],
		});

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry.refund_items).toHaveLength(1);
		expect(entry.refund_items[0]).toMatchObject({ trans_id: 'TXN_P', amount: 500 });
	});

	test('matches the refunded status case-insensitively', async () => {
		mockDb({
			orders: [makeOrder({ status: 'Refunded', trans_id: 'TXN_CI' })],
			refunds: [{ _id: 'r1', trans_id: 'TXN_CI', amount: 4000, remaining_amnt: 0, status: 'REFUNDED' }],
		});

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry.refund_items).toHaveLength(1);
	});

	test('omits refund_items for non-refunded orders and does not query refunds', async () => {
		mockDb({ orders: [makeOrder({ status: 'CAPTURED' })] });

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry).not.toHaveProperty('refund_items');
		expect(RefundModel.find).not.toHaveBeenCalled();
	});

	test('queries refunds only for the refunded orders on the page', async () => {
		mockDb({
			orders: [
				makeOrder({ status: 'CAPTURED', trans_id: 'TXN_OK' }),
				makeOrder({ _id: '507f1f77bcf86cd7994390bb', status: 'REFUNDED', trans_id: 'TXN_R' }),
			],
			refunds: [{ _id: 'r1', trans_id: 'TXN_R', amount: 4000, remaining_amnt: 0, status: 'REFUNDED' }],
		});

		const data = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(RefundModel.find).toHaveBeenCalledWith({ trans_id: { $in: ['TXN_R'] } });
		const captured = data.find((e) => e.transactionId === 'TXN_OK');
		const refunded = data.find((e) => e.transactionId === 'TXN_R');
		expect(captured).not.toHaveProperty('refund_items');
		expect(refunded.refund_items).toHaveLength(1);
	});

	test('refunded order with no refund records yields an empty refund_items array', async () => {
		mockDb({ orders: [makeOrder({ status: 'REFUNDED', trans_id: 'TXN_R' })], refunds: [] });

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry.refund_items).toEqual([]);
	});
});

describe('customReportService — amount & afterRedeemAmount', () => {
	test('amount is 0 for a fully points-funded order', async () => {
		mockDb({ orders: [makeOrder({ payment_type: 'Points', amount: 5000, prev_amount: 5000 })] });

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry.amount).toBe(0);
	});

	test('amount uses stored amount for a "Points + CARD" order', async () => {
		mockDb({ orders: [makeOrder({ payment_type: 'Points + CARD', amount: 4000, prev_amount: 10000 })] });

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry.amount).toBe(4000);
	});

	test('amount falls back to prev_amount when amount is absent', async () => {
		mockDb({ orders: [makeOrder({ amount: null, prev_amount: 7500 })] });

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry.amount).toBe(7500);
	});

	test('afterRedeemAmount is prev_amount minus pointValue in minor units when IsRedeem', async () => {
		const order = makeOrder({ prev_amount: 10000 });
		mockDb({
			orders: [order],
			xlsPoints: [{ orderId: order._id, IsRedeem: true, pointValue: 30 }],
		});

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		// 10000 (minor) - round(30 * 100) = 7000
		expect(entry.afterRedeemAmount).toBe(7000);
		expect(entry.redemption_details.IsRedeem).toBe(true);
	});

	test('afterRedeemAmount clamps to 0 when the point value exceeds prev_amount', async () => {
		const order = makeOrder({ prev_amount: 1000 });
		mockDb({
			orders: [order],
			xlsPoints: [{ orderId: order._id, IsRedeem: true, pointValue: 50 }],
		});

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry.afterRedeemAmount).toBe(0);
	});

	test('no afterRedeemAmount when the order has points but IsRedeem is false', async () => {
		const order = makeOrder();
		mockDb({
			orders: [order],
			xlsPoints: [{ orderId: order._id, IsRedeem: false, pointValue: 30 }],
		});

		const [entry] = (await customReportService(MERCHANT_ID, FROM, TO, NO_FILTERS)).data;

		expect(entry).not.toHaveProperty('afterRedeemAmount');
		expect(entry.redemption_details.IsRedeem).toBe(false);
	});
});
