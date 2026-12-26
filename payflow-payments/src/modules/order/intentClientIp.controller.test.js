/**
 * X-Client-Ip-Address on the order — what the intent controllers hand to the service.
 *
 * The header is read with the same rules as the audit row (first value of a list, `::ffff:` stripped, dropped unless it
 * is a plain IP), so the order and the audit row always agree on the value.
 */

'use strict';

jest.mock('../../database/models/merchant.js', () => ({}));
jest.mock('../../database/models/txnIpAudit.js', () => ({}));
jest.mock('../../shared/loggers/AppLogger.js', () => ({ error: jest.fn() }));
jest.mock('./service.js', () => ({
	createPaymentIntent: jest.fn(),
	createDirectSeamlessIntent: jest.fn(),
}));
jest.mock('../../schema/directIntent.js', () => ({
	validateDirectIntent: jest
		.fn()
		.mockReturnValue({ success: true, data: { card_details: { number: '4111111111111111' } } }),
}));
jest.mock('../../shared/utils/index.js', () => ({
	extractIp: jest.fn().mockReturnValue('10.0.0.1'),
	enrichLogWithOrder: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../core/ApiResponse.js', () => ({ ApiResponse: { success: jest.fn() } }));

const { createDirectIntent, createIntent } = require('./controller.js');
const { createDirectSeamlessIntent, createPaymentIntent } = require('./service.js');

const makeReq = (headers = {}) => ({
	requestId: 'req-1',
	headers: { host: 'pay.example.com', 'user-agent': 'jest', ...headers },
	body: { merchant_order_token: 'MOT-1', card_details: { number: '4111111111111111' } },
});

const ok = { response: { status: true }, order: { _id: 'order-1' }, stepStatus: 'INTENT_CREATED' };

beforeEach(() => {
	jest.clearAllMocks();
	createPaymentIntent.mockResolvedValue(ok);
	createDirectSeamlessIntent.mockResolvedValue(ok);
});

describe.each([
	['createIntent', createIntent, () => createPaymentIntent],
	['createDirectIntent', createDirectIntent, () => createDirectSeamlessIntent],
])('%s', (_name, handler, service) => {
	it('passes the X-Client-Ip-Address IP to the service', async () => {
		await handler(makeReq({ 'x-client-ip-address': '203.0.113.7' }), {}, jest.fn());

		expect(service()).toHaveBeenCalledWith(expect.objectContaining({ xClientIpAddress: '203.0.113.7' }));
	});

	it('takes the first value of a list and strips the ::ffff: prefix', async () => {
		await handler(makeReq({ 'x-client-ip-address': '::ffff:203.0.113.7, 198.51.100.1' }), {}, jest.fn());

		expect(service()).toHaveBeenCalledWith(expect.objectContaining({ xClientIpAddress: '203.0.113.7' }));
	});

	it('passes undefined when the header is absent', async () => {
		await handler(makeReq(), {}, jest.fn());

		expect(service()).toHaveBeenCalledWith(expect.objectContaining({ xClientIpAddress: undefined }));
	});

	it('passes undefined when the header is not an IP address', async () => {
		await handler(makeReq({ 'x-client-ip-address': 'not-an-ip' }), {}, jest.fn());

		expect(service()).toHaveBeenCalledWith(expect.objectContaining({ xClientIpAddress: undefined }));
	});
});
