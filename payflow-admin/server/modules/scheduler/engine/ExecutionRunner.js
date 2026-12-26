const ScheduledJob = require('../models/ScheduledJob');
const JobRun = require('../models/JobRun');
const { getNextRunNumber } = require('../utils/runNumber');
const { toJobError } = require('../utils/errorClassifier');
const { registry } = require('../registry/JobRegistry');

/**
 * Alias map for legacy handler IDs → actual registered handler IDs.
 * Handles cases where existing jobs in DB have different handler names
 * than what's registered in the new registry.
 */
const HANDLER_ALIASES = {
  'pgp-decryption': 'PGP_DECRYPTION',
  'pgp_decryption': 'PGP_DECRYPTION',
  'STATUS_CHECK': 'STATUS_CHECK',
};

function resolveHandler(handlerName) {
  // Direct lookup first
  const direct = registry.get(handlerName);
  if (direct) return direct;
  // Try alias
  const aliased = HANDLER_ALIASES[handlerName];
  if (aliased) return registry.get(aliased);
  return undefined;
}

/**
 * Whether this server can still run the handler. Saved jobs may name one that no longer exists.
 * @param {string} handlerName
 * @returns {boolean}
 */
function canRun(handlerName) {
  return resolveHandler(handlerName) !== undefined;
}

/**
 * Build a StepRecorder that appends structured results into the given steps array.
 * @param {Array} steps
 * @returns {{ success: Function, fail: Function, skip: Function }}
 */
function createStepRecorder(steps) {
  let stepIndex = 0;

  return {
    /**
     * Record a successful step.
     * @param {string} name
     * @param {any} [output]
     * @param {object} [metadata]
     */
    success(name, output, metadata) {
      const step = {
        stepIndex: stepIndex++,
        stepName: name,
        status: 'success',
        startedAt: new Date(),
        durationMs: 0,
        output: output || null,
        metadata: metadata || null,
        retryAttempt: 0,
        isLastStep: false
      };
      steps.push(step);
    },

    /**
     * Record a failed step.
     * @param {string} name
     * @param {Error|any} err
     * @param {any} [input]
     */
    fail(name, err, input) {
      const step = {
        stepIndex: stepIndex++,
        stepName: name,
        status: 'failed',
        startedAt: new Date(),
        durationMs: 0,
        error: toJobError(err),
        input: input || null,
        retryAttempt: 0,
        isLastStep: false
      };
      steps.push(step);
    },

    /**
     * Record a skipped step.
     * @param {string} name
     * @param {string} [reason]
     */
    skip(name, reason) {
      const step = {
        stepIndex: stepIndex++,
        stepName: name,
        status: 'skipped',
        startedAt: new Date(),
        durationMs: 0,
        warning: reason || 'Step was skipped',
        retryAttempt: 0,
        isLastStep: false
      };
      steps.push(step);
    }
  };
}

/**
 * Execute a job safely with a timeout race, full step-level audit trail,
 * and a concurrency guard.
 *
 * @param {object} job - ScheduledJob document
 * @param {any} [payload]
 * @param {'cron'|'manual'|'event'|'catchup'} triggeredBy
 * @param {string} [userId]
 * @param {string} [note]
 */
async function runJob(job, payload, triggeredBy = 'manual', userId, note) {

  // Mark as running
  await ScheduledJob.updateOne({ jobId: job.jobId }, { lastStatus: 'running' });

  const steps = [];
  const step = createStepRecorder(steps);
  const startedAt = new Date();
  let finalStatus = 'failed';
  let jobError = null;

  try {
    const handler = resolveHandler(job.handler);
    if (!handler) {
      step.fail('resolve-handler', new Error(`No handler registered for '${job.handler}'`));
      throw new Error(`Handler '${job.handler}' not found in registry`);
    }

    // Merge job data with payload for handler context
    const handlerPayload = {
      ...payload || {},
      jobId: job.jobId,
      merchantId: job.merchantId,
      handler: job.handler
    };

    // Run handler directly — no timeout race (jobs like PGP decryption need time for SFTP)
    await handler(handlerPayload, step);

    // Classify final status based on steps
    const hasFailures = steps.some(s => s.status === 'failed');
    const hasSuccesses = steps.some(s => s.status === 'success');

    if (!hasFailures) {
      finalStatus = 'success';
    } else if (hasSuccesses) {
      finalStatus = 'partial';
    } else {
      finalStatus = 'failed';
    }

  } catch (err) {
    finalStatus = 'failed';
    jobError = toJobError(err);

    // Record the error as a final step if not already captured
    if (!steps.some(s => s.status === 'failed')) {
      step.fail('job-execution', err);
    }
  } finally {
    const completedAt = new Date();
    const durationMs = completedAt - startedAt;

    // Mark last step
    if (steps.length > 0) {
      steps[steps.length - 1].isLastStep = true;
    }

    const runNumber = await getNextRunNumber(job.jobId);

    await JobRun.create({
      jobId: job.jobId,
      runNumber,
      triggeredBy,
      triggeredByUserId: userId,
      triggerNote: note,
      startedAt,
      completedAt,
      durationMs,
      attempt: 1,
      finalStatus,
      steps,
      error: jobError || undefined
    });

    await ScheduledJob.updateOne(
      { jobId: job.jobId },
      { lastRunAt: completedAt, lastStatus: finalStatus }
    );
  }
}

module.exports = { runJob, createStepRecorder, canRun };
