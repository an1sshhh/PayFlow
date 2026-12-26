const { customReportService, customRefundReportService } = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateReportRequest } = require('../../schema/customReport.js');

/** POST /api/custom_report — transaction report sourced from the orders collection. */
const customReport = async (req, res, next) => {
	try {
		const validation = validateReportRequest(req.body);
		if (!validation.success) {
			throw ApiError.badRequest(validation.message, { status: false, message: validation.message });
		}

		const { fromDate, toDate, filters } = validation.data;
		const result = await customReportService(req.body.merchant.id, fromDate, toDate, filters);

		if (!result.success) {
			throw ApiError.internal(result.message, { status: false, message: result.message });
		}

		return ApiResponse.success(res, { status: true, message: result.message, data: result.data }, result.message);
	} catch (error) {
		next(error);
	}
};

/** POST /api/custom_refund_report — refund report sourced from the refunds collection. */
const customRefundReport = async (req, res, next) => {
	try {
		const validation = validateReportRequest(req.body);
		if (!validation.success) {
			throw ApiError.badRequest(validation.message, { status: false, message: validation.message });
		}

		const { fromDate, toDate, filters } = validation.data;
		const result = await customRefundReportService(req.body.merchant.mid, fromDate, toDate, filters);

		if (!result.success) {
			throw ApiError.internal(result.message, { status: false, message: result.message });
		}

		return ApiResponse.success(res, { status: true, message: result.message, data: result.data }, result.message);
	} catch (error) {
		next(error);
	}
};

module.exports = { customReport, customRefundReport };
