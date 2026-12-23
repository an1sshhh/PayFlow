const fs = require('fs');

const config = require('../../config.js');
const Database = require('../../database/index.js');
const { queue } = require('../../shared/queue/index.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

class HealthCheckService {
	/** Full status: database, job worker, disk. `status` is `healthy` only when every decisive check passes. */
	async getHealthStatus() {
		const response = {
			timestamp: new Date().toISOString(),
			status: 'healthy',
			service: config.appName,
			version: process.env.npm_package_version || '1.0.0',
			environment: config.environment,
			uptimeSec: Math.round(process.uptime()),
			checks: {},
		};

		response.checks.database = await this.checkDatabase();
		response.checks.jobs = this.checkJobs();
		response.checks.gateways = this.checkGateways();
		response.checks.disk = this.checkDiskSpace();

		// The database decides; a full disk makes the instance unhealthy as well.
		const diskFull =
			typeof response.checks.disk.usagePercent === 'number' &&
			response.checks.disk.usagePercent >= config.health.diskUsageThreshold;
		if (!response.checks.database.connected || diskFull) {
			response.status = 'unhealthy';
		}
		return response;
	}

	/** Readiness: can this instance serve traffic right now? */
	async getReadinessStatus() {
		const database = await this.checkDatabase();
		return {
			status: database.connected ? 'ready' : 'not_ready',
			checks: { database },
		};
	}

	async checkDatabase() {
		const startedAt = Date.now();
		const connected = await Database.healthCheck();
		return { connected, latencyMs: Date.now() - startedAt };
	}

	checkJobs() {
		return { enabled: config.jobs.enabled, workerRunning: queue.isRunning() };
	}

	/**
	 * Registered acquirers and whether each can be used: `{ registered: ['razorpay'], configured:
	 * [], razorpay: { configured: false, status: 'not configured', mode: 'test', ... } }`. A missing
	 * key is not "unhealthy": the API runs, it just cannot take payments until the keys are set.
	 */
	checkGateways() {
		const clients = GatewayFactory.listClients();
		const result = { registered: GatewayFactory.listCodes(), configured: GatewayFactory.listConfiguredCodes() };
		for (const client of clients) {
			try {
				result[client.code] = client.configurationStatus();
			} catch (error) {
				result[client.code] = { configured: false, status: 'unknown', reason: error.message };
			}
		}
		return result;
	}

	checkDiskSpace() {
		try {
			const stats = fs.statfsSync('/');
			const totalBytes = stats.blocks * stats.bsize;
			const availableBytes = stats.bavail * stats.bsize;
			const usedBytes = totalBytes - availableBytes;
			const toGB = (bytes) => Math.round((bytes / 1024 / 1024 / 1024) * 100) / 100;
			return {
				totalGB: toGB(totalBytes),
				usedGB: toGB(usedBytes),
				availableGB: toGB(availableBytes),
				usagePercent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
				threshold: config.health.diskUsageThreshold,
			};
		} catch (error) {
			return { message: 'Disk space check failed', error: error.message };
		}
	}
}

module.exports = new HealthCheckService();
