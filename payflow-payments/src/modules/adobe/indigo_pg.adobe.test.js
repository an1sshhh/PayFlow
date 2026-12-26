/**
 * Checkout public-key cutover — the Adobe analytics endpoints verify their payload
 * for their own audience, bound to the order's referenceID.
 */

jest.mock('./adobe', () => ({}));
jest.mock('../../shared/utils/checkoutCrypto.js', () => ({
	...jest.requireActual('../../shared/utils/checkoutCrypto.js'),
	decryptCheckoutPayload: jest.fn(),
}));

const { payNowAdobe, page_load: pageLoad } = require('./indigo_pg.adobe.js');
const { AUD, decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');

const makeRes = () => {
	const res = { status: jest.fn(), send: jest.fn() };
	res.status.mockReturnValue(res);
	return res;
};

beforeEach(() => {
	jest.clearAllMocks();
	decryptCheckoutPayload.mockImplementation(() => {
		throw new Error('rejected');
	});
});

describe.each([
	['payNowAdobe', payNowAdobe, AUD.ADOBE_PAY_NOW],
	['page_load', pageLoad, AUD.ADOBE_PAGE_LOAD],
])('%s', (_name, handler, aud) => {
	it('verifies encrypted_data for its own audience, passing the request id for diagnostics', async () => {
		await handler({ body: { encrypted_data: 'jwe' }, headers: {}, requestId: 'req-9' }, makeRes());
		expect(decryptCheckoutPayload).toHaveBeenCalledWith('jwe', { aud, tid: expect.any(Function), requestId: 'req-9' });
	});

	it('binds the payload to the referenceID it carries', async () => {
		await handler({ body: { encrypted_data: 'jwe' }, headers: {} }, makeRes());
		const { tid } = decryptCheckoutPayload.mock.calls[0][1];
		expect(tid({ referenceID: 'REF-1', price: 10 })).toBe('REF-1');
	});

	it('answers a verification failure with the existing 400 and does no analytics work', async () => {
		const res = makeRes();
		await handler({ body: { encrypted_data: 'forged' }, headers: {} }, res);
		expect(res.status).toHaveBeenCalledWith(400);
		expect(res.send).toHaveBeenCalledWith({ error: 'Invalid encrypted data' });
	});
});
