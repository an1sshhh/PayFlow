/**
 * /health — disk-usage gate that the ELB health check depends on
 *
 * The probe must stay cheap (no child process on the event loop) and cached,
 * while the requirement "report unhealthy once disk usage reaches the threshold"
 * is unchanged.
 *
 * 1. Healthy below the threshold, unhealthy at/above it
 * 2. usagePercent is rounded up exactly like `df`
 * 3. The disk reading is cached between probes and refreshed after the TTL
 * 4. A failed reading is not cached and does not fail the probe
 * 5. No child process is spawned (the old execSync("df ...") is gone)
 * 6. app.js registers /health before the logger/CORS/session middleware and
 *    sets keep-alive timeouts above the ELB idle timeout
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fs = require('fs');
const nodePath = require('path');
const healthCheckService = require('../services/healthCheck.service');
const { diskUsageThreshold } = require('../config');

// statfs result for a 100-block filesystem with `used` blocks in use.
const statfsFor = (used) => ({ bsize: 4096, blocks: 100, bfree: 100 - used, bavail: 100 - used });

beforeEach(() => {
  healthCheckService._diskCache = null; // the service is a singleton
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('getHealthStatus()', () => {
  it('is healthy below the disk threshold', async () => {
    vi.spyOn(fs.promises, 'statfs').mockResolvedValue(statfsFor(diskUsageThreshold - 1));

    const health = await healthCheckService.getHealthStatus();

    expect(health.status).toBe('healthy');
    expect(health.checks.disk.usagePercent).toBe(diskUsageThreshold - 1);
    expect(health.checks.disk.threshold).toBe(diskUsageThreshold);
  });

  it('is unhealthy once usage reaches the threshold', async () => {
    vi.spyOn(fs.promises, 'statfs').mockResolvedValue(statfsFor(diskUsageThreshold));

    const health = await healthCheckService.getHealthStatus();

    expect(health.status).toBe('unhealthy');
    expect(health.checks.disk.usagePercent).toBe(diskUsageThreshold);
  });

  it('rounds usage up like df (85.1% is reported as 86%)', async () => {
    vi.spyOn(fs.promises, 'statfs').mockResolvedValue({ bsize: 4096, blocks: 1000, bfree: 149, bavail: 149 });

    const { checks } = await healthCheckService.getHealthStatus();

    expect(checks.disk.usagePercent).toBe(86);
  });

  it('reports sizes in GB', async () => {
    const GB_IN_BLOCKS = (1024 * 1024 * 1024) / 4096;
    vi.spyOn(fs.promises, 'statfs').mockResolvedValue({
      bsize: 4096,
      blocks: 10 * GB_IN_BLOCKS,
      bfree: 4 * GB_IN_BLOCKS,
      bavail: 4 * GB_IN_BLOCKS,
    });

    const { checks } = await healthCheckService.getHealthStatus();

    expect(checks.disk.totalGB).toBe(10);
    expect(checks.disk.usedGB).toBe(6);
    expect(checks.disk.availableGB).toBe(4);
  });
});

describe('disk reading cache', () => {
  it('reuses the reading between probes and refreshes it after the TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const statfs = vi.spyOn(fs.promises, 'statfs').mockResolvedValue(statfsFor(10));

    await healthCheckService.getHealthStatus();
    await healthCheckService.getHealthStatus();
    expect(statfs).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-01-01T00:00:31Z'));
    await healthCheckService.getHealthStatus();
    expect(statfs).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed reading and does not fail the probe', async () => {
    const statfs = vi
      .spyOn(fs.promises, 'statfs')
      .mockRejectedValueOnce(new Error('statfs boom'))
      .mockResolvedValueOnce(statfsFor(10));

    const failed = await healthCheckService.getHealthStatus();
    expect(failed.status).toBe('healthy');
    expect(failed.checks.disk.message).toBe('Disk space check failed');

    const recovered = await healthCheckService.getHealthStatus();
    expect(recovered.checks.disk.usagePercent).toBe(10);
    expect(statfs).toHaveBeenCalledTimes(2);
  });

  it('does not use a child process (the old execSync("df ...") blocked the event loop)', () => {
    // A runtime spy can't see a destructured `execSync`, so check the source.
    const serviceSource = fs.readFileSync(nodePath.join(__dirname, '..', 'services', 'healthCheck.service.js'), 'utf8');
    expect(serviceSource).not.toMatch(/require\(\s*['"](node:)?child_process['"]\s*\)/);
  });
});

describe('app.js wiring', () => {
  // app.js connects to MongoDB when required, so assert on its source instead.
  const source = fs.readFileSync(nodePath.join(__dirname, '..', 'app.js'), 'utf8');

  it('registers /health before the logger, CORS and session middleware', () => {
    const health = source.indexOf("app.get('/health'");
    expect(health).toBeGreaterThan(-1);
    expect(health).toBeLessThan(source.indexOf('app.use(centralizedLogger)'));
    expect(health).toBeLessThan(source.indexOf('app.use(cors(corsOptions))'));
    expect(health).toBeLessThan(source.indexOf('app.use(sessions('));
  });

  it('registers /health only once', () => {
    expect(source.split("app.get('/health'").length - 1).toBe(1);
  });

  it('keeps Node keep-alive timeouts above the 60s ELB idle timeout', () => {
    expect(source).toMatch(/server\.keepAliveTimeout\s*=\s*65\s*\*\s*1000/);
    expect(source).toMatch(/server\.headersTimeout\s*=\s*66\s*\*\s*1000/);
  });
});
