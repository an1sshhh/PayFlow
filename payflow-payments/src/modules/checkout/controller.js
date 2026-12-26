const { getPublicKeyService } = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');

/** GET /api/checkout/public-key — public JWK + kid + serverTime. Not cacheable: serverTime must be fresh. */
const getPublicKey = (req, res, next) => {
	try {
		const result = getPublicKeyService();
		if (!result.success) {
			throw ApiError.internal(result.message, { status: false, message: result.message });
		}

		res.set('Cache-Control', 'no-store');
		return ApiResponse.success(res, { status: true, message: result.message, data: result.data }, result.message);
	} catch (error) {
		next(error);
	}
};

module.exports = { getPublicKey };
