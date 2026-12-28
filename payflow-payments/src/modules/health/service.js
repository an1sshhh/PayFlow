const { execSync } = require('child_process');
const os = require('os');

const { diskUsageThreshold } = require('../../config.js');

class HealthCheckService {
	async getHealthStatus() {
		const response = {
			timestamp: new Date().toISOString(),
			status: 'healthy',
			version: process.env.npm_package_version || '1.0.0',
			environment: process.env.NODE_ENV || 'development',
			checks: {},
		};

		try {
			// Disk space check (decision maker for healthy/unhealthy)
			response.checks.disk = this.checkDiskSpace();

			// // CPU usage (informational only)
			// response.checks.cpu = this.checkCPU();

			// // RAM usage (informational only)
			// response.checks.ram = this.checkRAM();

			// Only disk check determines overall status
			if (response.checks.disk.usagePercent >= diskUsageThreshold) {
				response.status = 'unhealthy';
			}
		} catch (error) {
			response.status = 'unhealthy';
			response.error = error.message;
		}

		return response;
	}

	checkDiskSpace() {
		try {
			const output = execSync("df / | tail -1 | awk '{print $2, $3, $4, $5}'", { encoding: 'utf-8' }).trim();
			const [totalBlocks, usedBlocks, availBlocks, usePercent] = output.split(/\s+/);

			const totalBytes = parseInt(totalBlocks, 10) * 1024;
			const usedBytes = parseInt(usedBlocks, 10) * 1024;
			const availBytes = parseInt(availBlocks, 10) * 1024;
			const usagePercent = parseInt(usePercent.replace('%', ''), 10);

			const toGB = (bytes) => Math.round((bytes / 1024 / 1024 / 1024) * 100) / 100;

			return {
				totalGB: toGB(totalBytes),
				usedGB: toGB(usedBytes),
				availableGB: toGB(availBytes),
				usagePercent,
				threshold: diskUsageThreshold,
			};
		} catch (error) {
			return {
				message: 'Disk space check failed',
				error: error.message,
			};
		}
	}

	checkCPU() {
		try {
			const cpus = os.cpus();
			const totalCores = cpus.length;

			// Calculate average CPU usage across all cores
			let totalIdle = 0;
			let totalTick = 0;

			for (const cpu of cpus) {
				const { user, nice, sys, idle, irq } = cpu.times;
				totalTick += user + nice + sys + idle + irq;
				totalIdle += idle;
			}

			const usagePercent = Math.round(((totalTick - totalIdle) / totalTick) * 100 * 100) / 100;

			return {
				totalCores,
				usagePercent,
				model: cpus[0] ? cpus[0].model : 'unknown',
			};
		} catch (error) {
			return {
				message: 'CPU check failed',
				error: error.message,
			};
		}
	}

	checkRAM() {
		try {
			const totalBytes = os.totalmem();
			const freeBytes = os.freemem();
			const usedBytes = totalBytes - freeBytes;
			const usagePercent = Math.round((usedBytes / totalBytes) * 100 * 100) / 100;

			const toGB = (bytes) => Math.round((bytes / 1024 / 1024 / 1024) * 100) / 100;

			return {
				totalGB: toGB(totalBytes),
				usedGB: toGB(usedBytes),
				availableGB: toGB(freeBytes),
				usagePercent,
			};
		} catch (error) {
			return {
				message: 'RAM check failed',
				error: error.message,
			};
		}
	}

	async getReadinessStatus() {
		const checks = {
			disk: this.checkDiskSpace(),
			requiredEnvVars: this.checkEnvironmentVariables(),
		};

		const isReady =
			checks.disk &&
			checks.disk.usagePercent < diskUsageThreshold &&
			checks.requiredEnvVars &&
			checks.requiredEnvVars.missing &&
			checks.requiredEnvVars.missing.length === 0;

		return {
			status: isReady ? 'ready' : 'not_ready',
			checks,
		};
	}

	checkEnvironmentVariables() {
		const vercelPreview = process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'preview';
		// Vercel owns the listener and MongoDB uses the full connection URI.
		const requiredVars = ['NODE_ENV', vercelPreview ? 'DB_URL' : 'PORT', 'APP_URL', 'ENCRYPTION_KEY', 'ENCRYPTION_ALGORITHM'];
		const dbSuffixes = [
			'DB_NAME',
			'DB_MIN_POOL_SIZE',
			'DB_MAX_POOL_SIZE',
			'DB_HOST',
			'DB_PORT',
			'DB_USER',
			'DB_USER_PWD',
		];
		const missing = [];

		for (const name of requiredVars) {
			if (!process.env[name]) {
				missing.push(name);
			}
		}
		const allKeys = Object.keys(process.env);
		for (const suffix of vercelPreview ? [] : dbSuffixes) {
			const hasAny = allKeys.some((key) => key.endsWith(`_${suffix}`));
			if (!hasAny) {
				missing.push(`*_${suffix}`);
			}
		}

		return {
			message: missing.length === 0 ? 'All required environment variables are set' : `Missing: ${missing.join(', ')}`,
			missing,
		};
	}
}

module.exports = new HealthCheckService();
