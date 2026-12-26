const cron = require('node-cron');
let cronParser;
try {
  cronParser = require('cron-parser');
} catch (_) {
  // cron-parser is optional — nextRunAt will be skipped if missing
}

const ScheduledJob = require('../models/ScheduledJob');
const { eventBus } = require('./EventBus');
const { runJob, canRun } = require('./ExecutionRunner');

class SchedulerEngine {
  constructor() {
    /** @type {Map<string, { type: string, handle: any }>} */
    this._active = new Map();
    this._missedScanTimer = null;
  }

  /**
   * Boot the engine — loads all enabled jobs from DB and starts the missed-job scanner.
   */
  async boot() {
    const jobs = await ScheduledJob.find({ isEnabled: true }).lean();
    for (const job of jobs) {
      this._register(job);
    }
    for (const [id, entry] of this._active) {
    }
    this._startScheduleChecker();
  }

  /**
   * Reload a single job — stop its current schedule and re-register if still enabled.
   * Call this after any CRUD mutation on a job.
   * @param {string} jobId
   */
  async reload(jobId) {
    this._stop(jobId);
    const job = await ScheduledJob.findOne({ jobId }).lean();
    if (job && job.isEnabled) {
      this._register(job);
    }
  }

  /**
   * Stop all active schedules (cleanup on shutdown).
   */
  stopAll() {
    for (const [jobId] of this._active) {
      this._stop(jobId);
    }
    if (this._scheduleCheckerTask) {
      this._scheduleCheckerTask.stop();
      this._scheduleCheckerTask = null;
    }
    if (this._missedScanTimer) {
      clearInterval(this._missedScanTimer);
      this._missedScanTimer = null;
    }
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  /**
   * Register a job document with the appropriate scheduler primitive.
   * @param {object} job
   */
  _register(job) {
    const { jobId, triggerType, triggerConfig = {}, timeoutMs } = job;

    if (!canRun(job.handler)) {
      console.warn(`[SchedulerEngine] Skipping job '${jobId}': handler '${job.handler}' is not available`);
      return;
    }

    switch (triggerType) {
      case 'cron': {
        const cronCfg = triggerConfig.cron || {};
        const expr = cronCfg.cronExpression;
        const tz = cronCfg.timezone || 'Asia/Calcutta';

        if (!expr || !cron.validate(expr)) {
          console.warn(`[SchedulerEngine] Invalid cron expression for job '${jobId}': ${expr}`);
          return;
        }

        const nextRunAt = this._computeNextCron(expr, tz);
        if (nextRunAt) {
          ScheduledJob.updateOne({ jobId }, { nextRunAt }).catch(() => {});
        }

        const task = cron.schedule(expr, async () => {
          const fresh = await ScheduledJob.findOne({ jobId }).lean();
          if (!fresh || !fresh.isEnabled) {
            return;
          }
          await runJob(fresh, {}, 'cron').catch(err =>
            console.error(`[SchedulerEngine] cron job '${jobId}' error:`, err.message));
          // Update next run after firing
          const next = this._computeNextCron(expr, tz);
          if (next) ScheduledJob.updateOne({ jobId }, { nextRunAt: next }).catch(() => {});
        }, { timezone: tz });

        this._active.set(jobId, { type: 'cron', handle: task, cronExpression: expr });
        break;
      }

      case 'interval': {
        const intCfg = triggerConfig.interval || {};
        const intervalMs = intCfg.intervalMs || 60000;
        const startAfterMs = intCfg.startAfterMs || 0;
        const maxRuns = intCfg.maxRuns || 0; // 0 = unlimited
        let runCount = 0;

        const fire = async () => {
          const fresh = await ScheduledJob.findOne({ jobId }).lean();
          if (!fresh || !fresh.isEnabled) {
            this._stop(jobId);
            return;
          }
          runCount++;
          await runJob(fresh, {}, 'cron').catch(err =>
            console.error(`[SchedulerEngine] interval job '${jobId}' error:`, err.message));
          if (maxRuns > 0 && runCount >= maxRuns) {
            this._stop(jobId);
          }
        };

        const startTimer = setTimeout(() => {
          fire();
          const interval = setInterval(fire, intervalMs);
          // Replace the start-delay placeholder with the real interval handle
          this._active.set(jobId, { type: 'interval', handle: interval });
        }, startAfterMs);

        // Store the start-delay handle initially so _stop() can clear it
        this._active.set(jobId, { type: 'interval_start', handle: startTimer });
        break;
      }

      case 'once': {
        const onceCfg = triggerConfig.once || {};
        const runAt = onceCfg.runAt ? new Date(onceCfg.runAt) : null;
        if (!runAt) {
          console.warn(`[SchedulerEngine] 'once' job '${jobId}' has no runAt date.`);
          return;
        }
        const delay = runAt - Date.now();
        if (delay < 0) {
          console.warn(`[SchedulerEngine] 'once' job '${jobId}' runAt is in the past, skipping.`);
          return;
        }

        const timer = setTimeout(async () => {
          const fresh = await ScheduledJob.findOne({ jobId }).lean();
          if (!fresh || !fresh.isEnabled) return;
          await runJob(fresh, {}, 'cron').catch(err =>
            console.error(`[SchedulerEngine] once job '${jobId}' error:`, err.message));
          if (onceCfg.deleteAfterRun) {
            ScheduledJob.deleteOne({ jobId }).catch(() => {});
          } else {
            ScheduledJob.updateOne({ jobId }, { isEnabled: false }).catch(() => {});
          }
          this._active.delete(jobId);
        }, delay);

        this._active.set(jobId, { type: 'once', handle: timer });
        break;
      }

      case 'event': {
        const evCfg = triggerConfig.event || {};
        const eventName = evCfg.eventName;
        if (!eventName) {
          console.warn(`[SchedulerEngine] 'event' job '${jobId}' has no eventName.`);
          return;
        }

        const listener = async (payload) => {
          const fresh = await ScheduledJob.findOne({ jobId }).lean();
          if (!fresh || !fresh.isEnabled) return;
          await runJob(fresh, payload || {}, 'event').catch(err =>
            console.error(`[SchedulerEngine] event job '${jobId}' error:`, err.message));
        };

        eventBus.on(eventName, listener);
        this._active.set(jobId, { type: 'event', handle: { eventName, listener } });
        break;
      }

      default:
        console.warn(`[SchedulerEngine] Unknown triggerType '${triggerType}' for job '${jobId}'.`);
    }
  }

  /**
   * Stop and remove the active schedule for a job.
   * @param {string} jobId
   */
  _stop(jobId) {
    const entry = this._active.get(jobId);
    if (!entry) return;

    try {
      if (entry.type === 'cron' && entry.handle && typeof entry.handle.stop === 'function') {
        entry.handle.stop();
      } else if ((entry.type === 'interval' || entry.type === 'interval_start') && entry.handle) {
        clearInterval(entry.handle);
        clearTimeout(entry.handle);
      } else if (entry.type === 'once' && entry.handle) {
        clearTimeout(entry.handle);
      } else if (entry.type === 'event' && entry.handle) {
        eventBus.removeListener(entry.handle.eventName, entry.handle.listener);
      }
    } catch (e) {
      console.warn(`[SchedulerEngine] Error stopping job '${jobId}':`, e.message);
    }

    this._active.delete(jobId);
  }

  /**
   * Compute the next cron fire time using cron-parser if available.
   * @param {string} expr
   * @param {string} tz
   * @returns {Date|null}
   */
  _computeNextCron(expr, tz) {
    if (!cronParser) return null;
    try {
      const interval = cronParser.parseExpression(expr, { tz: tz || 'Asia/Calcutta', currentDate: new Date() });
      return interval.next().toDate();
    } catch (_) {
      return null;
    }
  }

  /**
   * Every-minute schedule checker — same pattern as the working Report Scheduler.
   * Picks up new enabled jobs, stops disabled ones, and reschedules updated crons.
   */
  _startScheduleChecker() {
    // Run immediately once, then every minute
    this._scheduleCheckerTask = cron.schedule('* * * * *', async () => {
      try {
        const enabledJobs = await ScheduledJob.find({ isEnabled: true }).lean();
        const enabledIds = new Set(enabledJobs.map(j => j.jobId));

        // Add new jobs / reschedule updated ones
        for (const job of enabledJobs) {
          if (!canRun(job.handler)) continue;

          const existing = this._active.get(job.jobId);
          const newCron = job.triggerConfig?.cron?.cronExpression;

          if (!existing) {
            // New enabled job — register it
            this._register(job);
          } else if (existing.type === 'cron' && newCron) {
            // Check if cron expression changed (compare stored vs current)
            const storedCron = existing.cronExpression;
            if (storedCron && storedCron !== newCron) {
              this._stop(job.jobId);
              this._register(job);
            }
          }
        }

        // Stop jobs that were disabled or deleted
        for (const [jobId] of this._active) {
          if (!enabledIds.has(jobId)) {
            this._stop(jobId);
          }
        }
      } catch (err) {
        console.error('[SchedulerEngine] Schedule checker error:', err.message);
      }
    });
  }
}

module.exports = { SchedulerEngine };
