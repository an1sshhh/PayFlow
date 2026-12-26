jest.mock('./service.js', () => ({ getPublicKeyService: jest.fn() }));
jest.mock('../../core/ApiResponse.js', () => ({ ApiResponse: { success: jest.fn() } }));

const { getPublicKey } = require('./controller.js');
const { getPublicKeyService } = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');

const DATA = { jwk: { kty: 'RSA' }, kid: 'kid-1', serverTime: 1760000000 };

const run = async () => {
	const req = {};
	const res = { set: jest.fn() };
	const next = jest.fn();
	await getPublicKey(req, res, next);
	return { res, next };
};

beforeEach(() => {
	jest.clearAllMocks();
});

describe('getPublicKey controller', () => {
	it('responds with the key envelope and forbids caching', async () => {
		getPublicKeyService.mockReturnValue({ success: true, statusCode: 200, message: 'Checkout public key', data: DATA });
		const { res, next } = await run();
		expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
		expect(ApiResponse.success).toHaveBeenCalledWith(
			res,
			{ status: true, message: 'Checkout public key', data: DATA },
			'Checkout public key'
		);
		expect(next).not.toHaveBeenCalled();
	});

	it('forwards a failed service result as an internal ApiError and sends nothing', async () => {
		getPublicKeyService.mockReturnValue({
			success: false,
			statusCode: 500,
			message: 'Checkout encryption is not available',
		});
		const { res, next } = await run();
		expect(next).toHaveBeenCalledTimes(1);
		const error = next.mock.calls[0][0];
		expect(error).toBeInstanceOf(ApiError);
		expect(error.statusCode).toBe(500);
		expect(res.set).not.toHaveBeenCalled();
		expect(ApiResponse.success).not.toHaveBeenCalled();
	});

	it('forwards an exception from the service to next()', async () => {
		const boom = new Error('boom');
		getPublicKeyService.mockImplementation(() => {
			throw boom;
		});
		const { next } = await run();
		expect(next).toHaveBeenCalledWith(boom);
	});
});
