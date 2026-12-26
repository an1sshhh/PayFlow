const { verifyOtpService } = require('./service.js');
const ApiError = require('../../../core/ApiError.js');
const { ApiResponse } = require('../../../core/ApiResponse.js');

module.exports.VerifyOtp = async (req, res, next) => {
	try {
		const reqBody = req.body;
		const result = await verifyOtpService(reqBody);

		if (!result.success) {
			if (result.statusCode === 400) {
				throw ApiError.badRequest(result.message);
			} else if (result.statusCode === 404) {
				throw ApiError.notFound(result.message);
			} else {
				throw ApiError.internal(result.message);
			}
		}

		ApiResponse.success(res, result.data, 'OTP verified successfully');
	} catch (error) {
		next(error);
	}
};
