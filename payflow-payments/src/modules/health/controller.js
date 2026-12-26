const HealthCheckService = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');

const healthCheck = async (req, res, next) => {
	try {
		const healthStatus = await HealthCheckService.getHealthStatus();

		if (healthStatus.status === 'healthy') {
			return ApiResponse.success(res, healthStatus, 'System is healthy', 200);
		}

		throw ApiError.internal('System is unhealthy', healthStatus);
	} catch (error) {
		return next(error);
	}
};

const readinessCheck = async (req, res, next) => {
	try {
		const readinessStatus = await HealthCheckService.getReadinessStatus();
		const statusCode = readinessStatus.status === 'ready' ? 200 : 503;

		if (readinessStatus.status === 'ready') {
			return ApiResponse.success(res, readinessStatus, 'System is ready', statusCode);
		}

		throw ApiError.serviceUnavailable('System is not ready', readinessStatus);
	} catch (error) {
		return next(error);
	}
};

const livenessCheck = (req, res) => {
	return res.status(200).json({
		status: 'alive',
		timestamp: new Date().toISOString(),
		uptime: process.uptime(),
	});
};

module.exports = {
	healthCheck,
	readinessCheck,
	livenessCheck,
};
