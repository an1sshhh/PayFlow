const { NgeniusSeamlessClient } = require('./index.js');
const XlsPoints = require('../../../../../database/models/xlsPoints.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { saveRefundJourney } = require('../../../../../shared/utils/refundJourney.js');

jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
	environment: 'SIT',
	ngeniusSdkUrl: 'https://sdk.example',
}));
jest.mock('../../../../../database/models/merchant.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn(), findOne: jest.fn() }));
jest.mock('../../../../../database/models/orderLogs.js', () => ({}));
jest.mock('../../../../../database/models/refundModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../../../database/models/xlsPoints.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../../../shared/utils/refundJourney.js', () => ({ saveRefundJourney: jest.fn() }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: (amount) => amount }));
jest.mock('../../../../../shared/utils/logger.js', () => ({ extraLogger: jest.fn().mockResolvedValue() }));

const credential = { BASE_URL: 'https://ni.example', OUTLET_REF: 'OUTLET-1' };
const REFUND_URL = 'https://ni.example/refund';

const buildOrder = (overrides = {}) => ({
	_id: 'OID-1',
	trans_id: 'VP1',
	status: 'CAPTURED',
	amount: 10000,
	curr_code: 'AED',
	acquirer_transaction_id: 'ACQ-1',
	temp_order_id: 'PAY-1',
	merchantInfo: { dummyCardNo: '4111111111111111' },
	...overrides,
});

const ngeniusOrder = (state) => ({
	data: {
		reference: 'ACQ-1',
		_embedded: {
			payment: [
				{
					state,
					merchantOrderReference: 'VP1',
					paymentMethod: { name: 'VISA' },
					authResponse: {},
					amount: { value: 10000 },
					_links: { 'cnp:refund': { href: REFUND_URL } },
				},
			],
		},
	},
});

describe('NgeniusSeamlessClient', () => {
	let client;

	beforeEach(() => {
		jest.clearAllMocks();
		client = new NgeniusSeamlessClient();
		jest.spyOn(client, 'generateToken').mockResolvedValue({ success: true, data: { access_token: 'tok' } });
	});

	it.each(['CAPTURED', 'PURCHASED', 'REVERSED', 'FAILED'])(
		'statusCheck reports the N-Genius state %s',
		async (state) => {
			axios.get.mockResolvedValue(ngeniusOrder(state));
			const result = await client.statusCheck('REQ-1', buildOrder(), credential, { body: {} });
			expect(result).toMatchObject({ success: true, data: { status_code: state } });
		}
	);

	it.each([
		['full', 10000, 'REFUNDED', 'REFUNDED'],
		['partial', 4000, 'PARTIALLY_REFUNDED', 'PARTIAL_REFUNDED'],
	])('sends a %s card refund for the requested amount', async (_name, amount, state, expected) => {
		axios.get.mockResolvedValue(ngeniusOrder('CAPTURED'));
		axios.post.mockResolvedValue({ data: { state, reference: 'RF-1' } });

		const result = await client.refund('REQ-1', buildOrder(), credential, amount);

		expect(result).toMatchObject({ success: true, status_code: expected, refundid: 'RF-1' });
		expect(result).not.toHaveProperty('points_note');
		expect(XlsPoints.findOne).not.toHaveBeenCalled();
		expect(axios.post).toHaveBeenCalledTimes(1);
		expect(axios.post.mock.calls[0].slice(0, 2)).toEqual([
			REFUND_URL,
			{ amount: { currencyCode: 'AED', value: amount } },
		]);
	});

	it.each([
		['a zero amount', {}, 0],
		['points on an order that redeemed points', { xlsPointsData: { used: 500 }, cancel_points: 500 }, 4000],
	])('refuses a refund with %s without calling the acquirer', async (_name, overrides, amount) => {
		const result = await client.refund('REQ-1', buildOrder(overrides), credential, amount);

		expect(result).toMatchObject({ success: false, error_code: 'POINTS_REFUND_NOT_SUPPORTED' });
		expect(axios.get).not.toHaveBeenCalled();
		expect(axios.post).not.toHaveBeenCalled();
		expect(axios.put).not.toHaveBeenCalled();
	});

	const points = (overrides) => ({
		IsRedeem: true,
		used: 100,
		ratio: 1,
		numberofpointsredeemed: 100,
		cancel_points: 0,
		remaining_cancel_points: 100,
		refId: 'REF-1',
		...overrides,
	});
	const mockPoints = (doc) => XlsPoints.findOne.mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) });

	it.each([
		['CAPTURED', 'no points were returned', points()],
		['PARTIALLY_REFUNDED', 'some points were returned', points({ cancel_points: 40, remaining_cancel_points: 60 })],
		['REVERSED', 'all points were returned', points({ cancel_points: 100, remaining_cancel_points: 0 })],
		['REVERSED', 'the points were never redeemed', points({ IsRedeem: false })],
		['REVERSED', 'there is no points record', null],
	])('statusCheck reports %s for a reversed full-points order when %s', async (state, _name, doc) => {
		axios.get.mockResolvedValue(ngeniusOrder('REVERSED'));
		mockPoints(doc);
		const result = await client.statusCheck('REQ-1', buildOrder({ amount: 100, prev_amount: 10000 }), credential);
		expect(result.data.status_code).toBe(state);
	});

	it('a full card refund reports the redeemed points it does not return', async () => {
		axios.get.mockResolvedValue(ngeniusOrder('CAPTURED'));
		axios.post.mockResolvedValue({ data: { state: 'REFUNDED', reference: 'RF-1' } });
		mockPoints(points());
		const order = buildOrder({ amount: 5000, prev_amount: 15000 });

		const result = await client.refund('REQ-1', order, credential, 5000);

		const note = '100 redeemed points were not returned and must be returned manually';
		expect(result).toMatchObject({ success: true, status_code: 'PARTIAL_REFUNDED', points_note: note });
		expect(result.message).toContain(note);
		expect(saveRefundJourney).toHaveBeenCalledWith('OID-1', note);
		expect(axios.post).toHaveBeenCalledTimes(1);
	});

	it('a failed points read does not turn a completed refund into a failure', async () => {
		axios.get.mockResolvedValue(ngeniusOrder('CAPTURED'));
		axios.post.mockResolvedValue({ data: { state: 'REFUNDED', reference: 'RF-1' } });
		XlsPoints.findOne.mockReturnValue({ lean: jest.fn().mockRejectedValue(new Error('down')) });
		const result = await client.refund('REQ-1', buildOrder({ prev_amount: 20000 }), credential, 10000);
		expect(result).toMatchObject({ success: true, status_code: 'REFUNDED' });
	});

	it('webhook rejects a body without an event and an order', async () => {
		expect(await client.webhook({})).toMatchObject({ success: false, acqName: 'NGENIUS_SEAMLESS' });
	});
});
