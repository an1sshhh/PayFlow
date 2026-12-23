const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateReportIdParam,
	validateDiscrepancyIdParam,
	validateStartRun,
	validateSyncTransactions,
	validateListReports,
	validateListReportDiscrepancies,
	validateListDiscrepancies,
	validateUpdateDiscrepancy,
	validateInjectDiscrepancy,
} = require('../../schema/reconciliation.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

/** Returns the validated payload or throws the 400 VALIDATION_ERROR of the request. */
const validated = (validation) => {
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data;
};

/** Sends a service result, or throws the ApiError a failed one stands for. */
const respond = (res, result) => {
	if (!result.success) throw ApiError.fromResult(result);
	return ApiResponse.fromResult(res, result);
};

/** POST /core/reconciliation/sync */
const syncTransactions = async (req, res, next) => {
	try {
		const body = validated(validateSyncTransactions(req.body));
		return respond(res, await service.syncGatewayTransactions(body, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/reconciliation/run */
const startRun = async (req, res, next) => {
	try {
		const body = validated(validateStartRun(req.body));
		const result = await service.startRun(body, buildContext(req));
		if (result.success) enrichLog(res, { status: result.data.status }, StepStatus.RECONCILIATION_STARTED);
		return respond(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/reconciliation/reports */
const listReports = async (req, res, next) => {
	try {
		const query = validated(validateListReports(req.query));
		return respond(res, await service.listReports(query));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/reconciliation/reports/:reportId */
const getReport = async (req, res, next) => {
	try {
		const { reportId } = validated(validateReportIdParam(req.params));
		return respond(res, await service.getReport(reportId));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/reconciliation/reports/:reportId/discrepancies */
const listReportDiscrepancies = async (req, res, next) => {
	try {
		const { reportId } = validated(validateReportIdParam(req.params));
		const query = validated(validateListReportDiscrepancies(req.query));
		return respond(res, await service.listDiscrepancies({ ...query, reportId }));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/reconciliation/discrepancies */
const listDiscrepancies = async (req, res, next) => {
	try {
		const query = validated(validateListDiscrepancies(req.query));
		return respond(res, await service.listDiscrepancies(query));
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/reconciliation/discrepancies/:discrepancyId */
const updateDiscrepancy = async (req, res, next) => {
	try {
		const { discrepancyId } = validated(validateDiscrepancyIdParam(req.params));
		const body = validated(validateUpdateDiscrepancy(req.body));
		return respond(res, await service.updateDiscrepancy(discrepancyId, body, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/reconciliation/inject-discrepancy (development only) */
const injectDiscrepancy = async (req, res, next) => {
	try {
		const body = validated(validateInjectDiscrepancy(req.body));
		return respond(res, await service.injectDiscrepancy(body, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	startRun,
	syncTransactions,
	listReports,
	getReport,
	listReportDiscrepancies,
	listDiscrepancies,
	updateDiscrepancy,
	injectDiscrepancy,
};
