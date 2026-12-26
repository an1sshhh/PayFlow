jest.mock('./service', () => ({
	balanceInquiryService: jest.fn(),
	pointsRedeemService: jest.fn(),
	cancelRedemptionService: jest.fn(),
	generateTokenService: jest.fn(),
}));
jest.mock('../../core/ApiResponse.js', () => ({ ApiResponse: { success: jest.fn() } }));
jest.mock('../../shared/utils/index.js', () => ({ decrypt: jest.fn() }));
jest.mock('../../shared/utils/checkoutCrypto.js', () => ({
	...jest.requireActual('../../shared/utils/checkoutCrypto.js'),
	decryptCheckoutPayload: jest.fn(),
}));
jest.mock('../../shared/utils/logger.js', () => ({
	extraLogger: jest.fn().mockResolvedValue(undefined),
	enrichLogWithOrder: jest.fn().mockResolvedValue(undefined),
}));

const { balanceInquiry } = require('./controller.js');
const { balanceInquiryService } = require('./service');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { AUD, decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');
const { enrichLogWithOrder } = require('../../shared/utils/logger.js');

// What the checkout page sends: the whole order next to the balance request itself
const PAYLOAD = {
	order: {
		_id: 'order-1',
		trans_id: 'enbd20cf0713',
		merchant_order_token: 'SANDESH249-515-6938',
		amount: 20,
		curr_code: 'AED',
		customer_email: 'customer@example.com',
		success_url: 'https://merchant.test/ok',
		additional_info: { cust_id: 'c-1', module: { id: 'MOD5678' } },
	},
	balancePayload: { channel: 'ECOM', mid: '987654', tid: '4532' },
	cardnumber: '4571234567890012',
};

// What the service reports back about the order it is working on (ids and amount only)
const SERVICE_ORDER = {
	merchant: { mid: 'mid-1' },
	_id: 'order-1',
	trans_id: 'enbd20cf0713',
	merchant_order_token: 'SANDESH249-515-6938',
	amount: 20,
	curr_code: 'AED',
};

const SUCCESS = {
	success: true,
	statusCode: 200,
	data: { balancevalues: [{ points: 100 }] },
	stepStatus: 'BALANCE_INQUIRY_SUCCESS',
	order: SERVICE_ORDER,
};

const buildReq = (body) => ({
	requestId: 'req-1',
	body,
	params: { txnId: 'enbd20cf0713' },
	headers: { mid: 'mid-1', password: 'pw' },
});
const run = async (req, result) => {
	balanceInquiryService.mockResolvedValue(result);
	const res = { locals: {} };
	const next = jest.fn();
	await balanceInquiry(req, res, next);
	return { res, next };
};

beforeEach(() => {
	jest.clearAllMocks();
});

describe('balanceInquiry controller — what the request log shows', () => {
	it.each([
		[
			'an encrypted payload',
			() => {
				decryptCheckoutPayload.mockReturnValue(PAYLOAD);
				return buildReq({ payload: 'encrypted-blob' });
			},
		],
		['a plain body', () => buildReq(PAYLOAD)],
	])('logs the request itself, not the order that rides along with it (%s)', async (_label, build) => {
		const { res } = await run(build(), SUCCESS);

		const [, , loggedRequest] = enrichLogWithOrder.mock.calls[0];
		expect(loggedRequest).toEqual({ balancePayload: PAYLOAD.balancePayload, cardnumber: PAYLOAD.cardnumber });
		expect(Object.hasOwn(loggedRequest, 'order')).toBe(false);
		expect(enrichLogWithOrder.mock.calls[0][1]).toBe(res);
	});

	it('still hands the service the whole payload, order included', async () => {
		await run(buildReq(PAYLOAD), SUCCESS);

		expect(balanceInquiryService).toHaveBeenCalledWith(expect.objectContaining({ data: PAYLOAD, reqId: 'req-1' }));
	});

	it("keeps the order for the log fields: the order handed to enrichment is the service's id-only order", async () => {
		await run(buildReq(PAYLOAD), SUCCESS);

		expect(enrichLogWithOrder.mock.calls[0][0]).toBe(SERVICE_ORDER);
	});

	it('does not repeat the order in the response log either', async () => {
		await run(buildReq(PAYLOAD), SUCCESS);

		const loggedResponse = enrichLogWithOrder.mock.calls[0][3];
		expect(Object.hasOwn(loggedResponse, 'order')).toBe(false);
		expect(loggedResponse).toMatchObject({ success: true, data: SUCCESS.data, stepStatus: 'BALANCE_INQUIRY_SUCCESS' });
	});

	it('answers the caller exactly as before', async () => {
		const { res, next } = await run(buildReq(PAYLOAD), SUCCESS);

		expect(ApiResponse.success).toHaveBeenCalledWith(res, SUCCESS.data, 'Balance inquiry successful', 200);
		expect(next).not.toHaveBeenCalled();
	});

	it('logs a failed request the same way and still fails it', async () => {
		const failure = {
			success: false,
			statusCode: 400,
			message: 'Missing required parameters: cardnumber',
			stepStatus: 'INVALID REQUEST',
			order: SERVICE_ORDER,
		};
		const { next } = await run(buildReq({ order: PAYLOAD.order, balancePayload: PAYLOAD.balancePayload }), failure);

		const [, , loggedRequest, loggedResponse, , level] = enrichLogWithOrder.mock.calls[0];
		expect(Object.hasOwn(loggedRequest, 'order')).toBe(false);
		expect(Object.hasOwn(loggedResponse, 'order')).toBe(false);
		expect(level).toBe('ERROR');
		expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
	});
});

describe('balanceInquiry controller — transaction IP audit identifiers', () => {
	it('hands the audit the order ids from inside an encrypted payload', async () => {
		decryptCheckoutPayload.mockReturnValue(PAYLOAD);
		const { res } = await run(buildReq({ payload: 'encrypted-blob' }), SUCCESS);

		expect(res.locals.txnIpAuditIdentifiers).toEqual({
			trans_id: 'enbd20cf0713',
			merchant_order_token: 'SANDESH249-515-6938',
		});
	});

	it('prefers top-level trans_id / merchant_order_token over the order ones', async () => {
		const { res } = await run(buildReq({ ...PAYLOAD, trans_id: 'vp-top', merchant_order_token: 'mot-top' }), SUCCESS);

		expect(res.locals.txnIpAuditIdentifiers).toEqual({ trans_id: 'vp-top', merchant_order_token: 'mot-top' });
	});

	it('leaves both empty when the caller sends neither, and the inquiry still succeeds', async () => {
		const { res, next } = await run(buildReq({ cardnumber: PAYLOAD.cardnumber }), SUCCESS);

		expect(res.locals.txnIpAuditIdentifiers).toEqual({ trans_id: undefined, merchant_order_token: undefined });
		expect(ApiResponse.success).toHaveBeenCalled();
		expect(next).not.toHaveBeenCalled();
	});
});

describe('balanceInquiry controller — checkout payload binding', () => {
	it('verifies an encrypted payload for enbd.balance-inquiry, bound to the :txnId of the URL', async () => {
		decryptCheckoutPayload.mockReturnValue(PAYLOAD);
		await run(buildReq({ payload: 'encrypted-blob' }), SUCCESS);

		expect(decryptCheckoutPayload).toHaveBeenCalledWith('encrypted-blob', {
			aud: AUD.ENBD_BALANCE_INQUIRY,
			tid: 'enbd20cf0713',
			requestId: 'req-1',
		});
	});

	it('stops at the error and never calls the service when verification fails', async () => {
		const rejection = ApiError.badRequest('Invalid request');
		decryptCheckoutPayload.mockImplementation(() => {
			throw rejection;
		});
		const { next } = await run(buildReq({ payload: 'forged' }), SUCCESS);

		expect(next).toHaveBeenCalledWith(rejection);
		expect(balanceInquiryService).not.toHaveBeenCalled();
	});

	it('does not verify anything for a plain (non-encrypted) body', async () => {
		await run(buildReq(PAYLOAD), SUCCESS);

		expect(decryptCheckoutPayload).not.toHaveBeenCalled();
		expect(balanceInquiryService).toHaveBeenCalledWith(expect.objectContaining({ data: PAYLOAD }));
	});
});
