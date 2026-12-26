/**
 * statusCheck controller and the per-merchant skip of the status-check rate limit.
 *
 * The controller hands the service a strict boolean (only a merchant flag of `true` counts) and a callback that marks
 * the Kibana request line when a call got past the limit because of the skip. What the merchant receives must not change.
 */

'use strict';

jest.mock('../../database/models/merchant.js', () => ({}));
jest.mock('../../database/models/txnIpAudit.js', () => ({}));
jest.mock('../../shared/loggers/AppLogger.js', () => ({ error: jest.fn() }));
jest.mock('./service.js', () => ({
	checkPaymentStatus: jest.fn(),
}));
jest.mock('../../shared/utils/index.js', () => ({
	extractIp: jest.fn().mockReturnValue('10.0.0.1'),
	enrichLogWithOrder: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../core/ApiResponse.js', () => ({ ApiResponse: { success: jest.fn() } }));

const { statusCheck } = require('./controller.js');
const { checkPaymentStatus } = require('./service.js');
const { ApiResponse } = require('../../core/ApiResponse.js');

const makeReq = (merchant) => ({
	query: {},
	requestId: 'req-1',
	headers: { mid: 'M1' },
	body: { identifier: 'T1', merchant: { id: 'm-id', ...merchant } },
});

const makeRes = () => ({ locals: { __payflowLog: { req: { extraData: { method: 'POST' } } } } });

beforeEach(() => {
	jest.clearAllMocks();
	checkPaymentStatus.mockResolvedValue({
		success: true,
		data: { status: 'ok' },
		order: { _id: 'order-1' },
		stepStatus: 'CHECK_DONE',
	});
});

describe('statusCheck: skip of the rate limit', () => {
	it('passes skipRateLimit true when the merchant flag is true', async () => {
		await statusCheck(makeReq({ skip_status_check_rate_limit: true }), makeRes(), jest.fn());

		expect(checkPaymentStatus).toHaveBeenCalledWith(expect.objectContaining({ skipRateLimit: true }));
	});

	it.each([false, undefined, 'true'])('passes skipRateLimit false when the merchant flag is %p', async (flag) => {
		await statusCheck(makeReq({ skip_status_check_rate_limit: flag }), makeRes(), jest.fn());

		expect(checkPaymentStatus).toHaveBeenCalledWith(expect.objectContaining({ skipRateLimit: false }));
	});

	it('gives the service a callback that records the skip on the request log', async () => {
		const res = makeRes();
		await statusCheck(makeReq({ skip_status_check_rate_limit: true }), res, jest.fn());

		const { onLimitSkipped } = checkPaymentStatus.mock.calls[0][0];
		onLimitSkipped(7);

		expect(res.locals.__payflowLog.req.extraData).toEqual({
			method: 'POST',
			statusCheckRateLimitSkipped: true,
			statusCheckCount: 7,
		});
	});

	it('sends the merchant the same response as before', async () => {
		const res = makeRes();
		await statusCheck(makeReq({ skip_status_check_rate_limit: true }), res, jest.fn());

		expect(ApiResponse.success).toHaveBeenCalledWith(res, { status: 'ok' }, 'Status Check successful');
	});
});
