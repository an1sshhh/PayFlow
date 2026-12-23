const { JobStatus, JobBackoffType } = require('../../types/jobNames.js');
const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

const backoffSchema = new Schema(
	{
		type: { type: String, default: JobBackoffType.EXPONENTIAL }, // JobBackoffType
		delayMs: { type: Number, default: 1000 },
		maxDelayMs: { type: Number, default: 300000 },
		jitter: { type: Number, default: 0.2 }, // 0-1: +- fraction of the delay
	},
	SUB
);

const lastErrorSchema = new Schema(
	{
		message: { type: String, default: '' },
		stack: { type: String, default: null },
		attempt: { type: Number, default: 0 },
		at: { type: Date, default: null },
	},
	SUB
);

/** A persistent background job. Infrastructure of src/shared/queue - use the queue API, not this model. */
const jobSchema = new Schema(
	{
		_id: idField('job'),
		name: { type: String, required: true }, // JobNames
		payload: { type: Schema.Types.Mixed, default: () => ({}) },
		status: { type: String, default: JobStatus.QUEUED }, // JobStatus
		priority: { type: Number, default: 0 }, // lower runs first
		runAt: { type: Date, default: () => new Date() }, // not before
		attempts: { type: Number, default: 0 }, // number of times a worker claimed it
		maxAttempts: { type: Number, default: 5 },
		backoff: { type: backoffSchema, default: () => ({}) },
		dedupeKey: { type: String, default: null }, // at most one job document per key
		repeatEveryMs: { type: Number, default: null }, // recurring job: re-queued after every run
		lockedBy: { type: String, default: null }, // worker id holding the lease
		lockedUntil: { type: Date, default: null }, // lease expiry
		lastError: { type: lastErrorSchema, default: null },
		result: { type: Schema.Types.Mixed, default: null },
		startedAt: { type: Date, default: null },
		completedAt: { type: Date, default: null },
		failedAt: { type: Date, default: null },
		expiresAt: { type: Date, default: null }, // COMPLETED / DEAD jobs are purged after this
	},
	baseOptions('jobs')
);

// The claim query: QUEUED jobs that are due, by priority then age.
jobSchema.index({ status: 1, priority: 1, runAt: 1 });
// Stalled-job recovery: ACTIVE jobs whose lease expired.
jobSchema.index({ status: 1, lockedUntil: 1 });
// Queue statistics and per-name inspection.
jobSchema.index({ name: 1, status: 1, createdAt: -1 });
// De-duplication: a second enqueue with the same key is a no-op while the document exists.
jobSchema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
// Finished jobs disappear on their own.
jobSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = defineModel('Job', jobSchema, 'jobs');
