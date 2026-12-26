'use strict';

const fs = require('fs');
const { diskUsageThreshold } = require('../config');

// ELB probes hit /health every few seconds from several nodes. The disk reading
// only needs to be fresh enough to catch a filling disk, so reuse it for this
// long instead of touching the filesystem on every probe.
const DISK_CACHE_TTL_MS = 30 * 1000;

class HealthCheckService {
    constructor() {
        this._diskCache = null;
    }

    /**
     * Get health status based on disk usage
     * Returns status and disk information
     */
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
            response.checks.disk = await this.checkDiskSpace();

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

    /**
     * Check disk space usage on root filesystem
     * Returns disk usage statistics and compares against threshold.
     *
     * Uses fs.statfs (async, in-process) instead of spawning `df | tail | awk`
     * with execSync, which blocked the event loop on every probe. Numbers are
     * derived the way df derives them, so usagePercent matches `df /`.
     */
    async checkDiskSpace() {
        const now = Date.now();
        if (this._diskCache && now - this._diskCache.at < DISK_CACHE_TTL_MS) {
            return this._diskCache.value;
        }

        try {
            const stats = await fs.promises.statfs('/');

            const totalBytes = stats.blocks * stats.bsize;
            const usedBytes = (stats.blocks - stats.bfree) * stats.bsize;
            const availBytes = stats.bavail * stats.bsize;
            // df: Use% = used / (used + available), rounded up.
            const usagePercent = Math.ceil((usedBytes * 100) / (usedBytes + availBytes));

            const toGB = (bytes) => Math.round((bytes / 1024 / 1024 / 1024) * 100) / 100;

            const value = {
                totalGB: toGB(totalBytes),
                usedGB: toGB(usedBytes),
                availableGB: toGB(availBytes),
                usagePercent,
                threshold: diskUsageThreshold,
            };
            this._diskCache = { at: now, value };
            return value;
        } catch (error) {
            // Failures are not cached, so the next probe retries immediately.
            return {
                message: 'Disk space check failed',
                error: error.message,
            };
        }
    }
}

module.exports = new HealthCheckService();
