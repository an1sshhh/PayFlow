const service = require('./service.js');
const gatewayServices = require('./services.js');
const statusMapping = require('./statusMapping.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateCreateGateway,
	validateGatewayCodeParam,
	validateListDowntimes,
	validateListGatewayTransactions,
	validateMetricsQuery,
	validateReplaceStatusMapping,
	validateUpdateGateway,
} = require('../../schema/gateway.js');
const { validateReplaceGatewayServices } = require('../../schema/paymentMethod.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

/** @private validated `:gatewayCode`, or throws 400 */
function gatewayCodeOf(req) {
	const validation = validateGatewayCodeParam(req.params);
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data.gatewayCode;
}

/** @private validates `validator(source)` or throws 400 */
function validated(validator, source) {
	const validation = validator(source);
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data;
}

/** @private runs a service call and answers with its result */
async function respond(res, resultPromise) {
	const result = await resultPromise;
	if (!result.success) throw ApiError.fromResult(result);
	return ApiResponse.fromResult(res, result);
}

/** GET /core/gateways/options */
const listGatewayOptions = async (req, res, next) => {
	try {
		return await respond(res, service.listGatewayOptions());
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways/integrations */
const listIntegrations = async (req, res, next) => {
	try {
		return await respond(res, service.listGatewayIntegrations());
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways */
const listGateways = async (req, res, next) => {
	try {
		return await respond(res, service.listAllGateways());
	} catch (error) {
		return next(error);
	}
};

/** POST /core/gateways */
const createGateway = async (req, res, next) => {
	try {
		const input = validated(validateCreateGateway, req.body);
		enrichLog(res, { gatewayCode: input.code });
		return await respond(res, service.createGateway(input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways/:gatewayCode */
const getGateway = async (req, res, next) => {
	try {
		return await respond(res, service.getGateway(gatewayCodeOf(req)));
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/gateways/:gatewayCode */
const updateGateway = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		const input = validated(validateUpdateGateway, req.body);
		enrichLog(res, { gatewayCode });
		return await respond(res, service.updateGateway(gatewayCode, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/gateways/:gatewayCode/health-check */
const runHealthCheck = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		enrichLog(res, { gatewayCode }, StepStatus.GATEWAY_HEALTH_CHANGED);
		return await respond(res, service.runHealthCheck(gatewayCode, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/gateways/:gatewayCode/circuit/reset */
const resetCircuit = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		enrichLog(res, { gatewayCode }, StepStatus.GATEWAY_CIRCUIT_CHANGED);
		return await respond(res, service.resetGatewayCircuit(gatewayCode, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways/:gatewayCode/metrics */
const getMetrics = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		const query = validated(validateMetricsQuery, req.query);
		return await respond(res, service.getGatewayMetrics(gatewayCode, query));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways/:gatewayCode/downtimes */
const listDowntimes = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		const query = validated(validateListDowntimes, req.query);
		return await respond(res, service.listGatewayDowntimes(gatewayCode, query));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways/:gatewayCode/transactions */
const listTransactions = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		const query = validated(validateListGatewayTransactions, req.query);
		return await respond(res, service.listGatewayTransactions(gatewayCode, query));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways/:gatewayCode/status-mapping */
const getStatusMapping = async (req, res, next) => {
	try {
		return await respond(res, statusMapping.getStatusMapping(gatewayCodeOf(req)));
	} catch (error) {
		return next(error);
	}
};

/** PUT /core/gateways/:gatewayCode/status-mapping */
const replaceStatusMapping = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		const input = validated(validateReplaceStatusMapping, req.body);
		enrichLog(res, { gatewayCode });
		return await respond(res, statusMapping.replaceStatusMapping(gatewayCode, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/gateways/:gatewayCode/services */
const getServices = async (req, res, next) => {
	try {
		return await respond(res, gatewayServices.getGatewayServices(gatewayCodeOf(req)));
	} catch (error) {
		return next(error);
	}
};

/** PUT /core/gateways/:gatewayCode/services (partial per service) */
const replaceServices = async (req, res, next) => {
	try {
		const gatewayCode = gatewayCodeOf(req);
		const input = validated(validateReplaceGatewayServices, req.body);
		enrichLog(res, { gatewayCode });
		return await respond(res, gatewayServices.replaceGatewayServices(gatewayCode, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	getServices,
	replaceServices,
	listGateways,
	createGateway,
	listGatewayOptions,
	listIntegrations,
	getStatusMapping,
	replaceStatusMapping,
	getGateway,
	updateGateway,
	runHealthCheck,
	resetCircuit,
	getMetrics,
	listDowntimes,
	listTransactions,
};
