const HealthCheckService = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

/** GET /health and GET /health/status - full status of the instance. */
const healthCheck = async (req, res, next) => {
	try {
		const healthStatus = await HealthCheckService.getHealthStatus();

		if (healthStatus.status === 'healthy') {
			return ApiResponse.success(res, healthStatus, 'System is healthy');
		}

		throw ApiError.serviceUnavailable('System is unhealthy', ErrorCodes.SERVICE_UNAVAILABLE, healthStatus);
	} catch (error) {
		return next(error);
	}
};

/** GET /health/ready - readiness probe: 200 when the database answers, 503 otherwise. */
const readinessCheck = async (req, res, next) => {
	try {
		const readinessStatus = await HealthCheckService.getReadinessStatus();

		if (readinessStatus.status === 'ready') {
			return ApiResponse.success(res, readinessStatus, 'System is ready');
		}

		throw ApiError.serviceUnavailable('System is not ready', ErrorCodes.SERVICE_UNAVAILABLE, readinessStatus);
	} catch (error) {
		return next(error);
	}
};

/** GET /health/live - liveness probe: the process is up. Touches nothing else. */
const livenessCheck = (req, res) => {
	return ApiResponse.success(
		res,
		{ status: 'alive', timestamp: new Date().toISOString(), uptimeSec: Math.round(process.uptime()) },
		'System is alive'
	);
};

module.exports = {
	healthCheck,
	readinessCheck,
	livenessCheck,
};
