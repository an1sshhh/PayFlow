const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { isDuplicateKeyError } = require('../../database/index.js');
const Job = require('../../database/models/job.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { JobStatus, JobBackoffType } = require('../../types/jobNames.js');
const { StepStatus } = require('../../types/stepStatus.js');
const AppLogger = require('../loggers/AppLogger.js');
const { newId } = require('../utils/ids.js');

const DEFAULT_JOB_MAX_ATTEMPTS = 5;
const DEFAULT_JOB_BACKOFF = Object.freeze({
	type: JobBackoffType.EXPONENTIAL,
	delayMs: 1000,
	maxDelayMs: 300000,
	jitter: 0.2,
});

// Lower-priority jobs (priority > 0) are claimed after the others, but a backlog must not shut them
// out: every OVERDUE_CLAIM_EVERY-th claim takes one that has been due for OVERDUE_AFTER_MS first.
const OVERDUE_AFTER_MS = 30 * 1000;
const OVERDUE_CLAIM_EVERY = 4;

/** Throw from a job handler to move the job straight to DEAD (no further attempts). */
class UnrecoverableJobError extends Error {
	constructor(message) {
		super(message);
		this.name = 'UnrecoverableJobError';
	}
}

/**
 * Throw from a job handler to say "not done yet, run me again in `delayMs`": the handler picks
 * the delay instead of the job's backoff policy. It still counts as an attempt - once
 * maxAttempts is reached the job goes DEAD (check ctx.isLastAttempt first to finalise state).
 * Used for polling (payment / refund status) and webhook redelivery with a known next time.
 */
class RetryJobLater extends Error {
	constructor(delayMs, message = 'job asked to be retried later') {
		super(message);
		this.name = 'RetryJobLater';
		this.delayMs = Math.max(0, Math.round(delayMs));
	}
}

/**
 * Delay before the next run, given that attempt `attempt` (1-based) just failed.
 *   exponential: min(maxDelayMs, delayMs * 2^(attempt - 1))      fixed: min(maxDelayMs, delayMs)
 * then multiplied by a random factor in [1 - jitter, 1 + jitter].
 *
 * @param {{ type?: string, delayMs?: number, maxDelayMs?: number, jitter?: number }} backoff
 * @param {number} attempt 1-based number of the attempt that failed
 * @param {() => number} [random] injectable for tests
 * @returns {number} milliseconds
 */
function computeBackoffMs(backoff, attempt, random = Math.random) {
	const policy = { ...DEFAULT_JOB_BACKOFF, ...(backoff || {}) };
	const exponent = Math.min(Math.max(attempt, 1) - 1, 30);
	const base = policy.type === JobBackoffType.FIXED ? policy.delayMs : policy.delayMs * 2 ** exponent;
	const capped = Math.min(policy.maxDelayMs, base);
	const jitter = Math.min(Math.max(policy.jitter, 0), 1);
	const factor = 1 + (random() * 2 - 1) * jitter;
	return Math.max(0, Math.round(capped * factor));
}

/**
 * @typedef {object} JobContext
 * @property {string} jobId
 * @property {string} name
 * @property {number} attempt       1-based number of this run
 * @property {number} maxAttempts
 * @property {boolean} isLastAttempt true when a failure of this run makes the job DEAD
 * @property {AbortSignal} signal   aborted when the worker lost its lease or is shutting down
 */

/**
 * MongoDB-backed persistent job queue (no Redis).
 *
 *  - Atomic claim: findOneAndUpdate({ status: QUEUED, runAt <= now }) -> { status: ACTIVE, lease }.
 *    MongoDB re-evaluates the filter under the document lock, so two workers never claim one job.
 *  - Lease + heartbeat: an ACTIVE job carries lockedBy / lockedUntil; the worker extends the
 *    lease while the handler runs. If the worker dies the lease expires and recoverStalled()
 *    re-queues the job (or kills it when its attempts are used up) -> at-least-once execution.
 *  - Order: priority (lower first), then age. One claim in OVERDUE_CLAIM_EVERY is reserved for
 *    overdue low-priority jobs, so they are delayed by a backlog but never starved.
 *  - Finishing a job is guarded by lockedBy, so a worker that lost its lease cannot overwrite the
 *    outcome recorded by the worker that took over.
 *  - Retries: exponential backoff with jitter (computeBackoffMs); DEAD after maxAttempts.
 *  - Delayed jobs (delayMs / runAt), de-duplication (dedupeKey), recurring jobs (schedule).
 *
 * Handlers MUST be idempotent: a job can run more than once.
 */
class MongoJobQueue {
	/**
	 * @param {{ pollMs?: number, concurrency?: number, leaseMs?: number,
	 *           completedRetentionMs?: number, deadRetentionMs?: number }} [options]
	 */
	constructor(options = {}) {
		this.handlers = new Map();
		this.workerId = newId('worker');
		this.pollMs = options.pollMs ?? config.jobs.pollMs;
		this.concurrency = options.concurrency ?? config.jobs.concurrency;
		this.leaseMs = options.leaseMs ?? config.jobs.leaseMs;
		this.completedRetentionMs = options.completedRetentionMs ?? config.jobs.completedRetentionMs;
		this.deadRetentionMs = options.deadRetentionMs ?? config.jobs.deadRetentionMs;

		this.running = false;
		this.loopPromise = null;
		this.wake = null;
		this.lastRecoveryAt = 0;
		this.active = new Map();
		this.claimCount = 0;
	}

	/** @private native collection: claim / finish use pipelines and must bypass Mongoose casting */
	get collection() {
		return Job.collection;
	}

	/* ---------------------------------------------------------------- producers */

	/**
	 * Registers the function that executes jobs of one name. Call once per name at startup
	 * (from the owning module's jobs.js).
	 * @param {string} name JobNames value
	 * @param {(payload: object, ctx: JobContext) => Promise<unknown>} handler
	 */
	registerHandler(name, handler) {
		if (typeof handler !== 'function') throw new Error(`Job handler for "${name}" must be a function`);
		if (this.handlers.has(name)) throw new Error(`Job handler for "${name}" is already registered`);
		this.handlers.set(name, handler);
	}

	/** @returns {boolean} */
	hasHandler(name) {
		return this.handlers.has(name);
	}

	/** Removes every registered handler (tests only). */
	clearHandlers() {
		this.handlers.clear();
	}

	/**
	 * Adds a job.
	 * @param {string} name JobNames value
	 * @param {object} [payload] plain JSON
	 * @param {object} [options]
	 * @param {number} [options.delayMs] run not before now + delayMs
	 * @param {Date} [options.runAt] run not before this instant (wins over delayMs)
	 * @param {number} [options.maxAttempts] default 5
	 * @param {{ type?: 'exponential'|'fixed', delayMs?: number, maxDelayMs?: number, jitter?: number }} [options.backoff]
	 * @param {string} [options.dedupeKey] a second enqueue with the same key returns the existing
	 *        job for as long as that job document exists (also after it completed)
	 * @param {number} [options.priority] lower runs first (default 0); an overdue job with a higher
	 *        number still gets a share of the claims
	 * @param {import('mongoose').ClientSession} [options.session] enqueue inside the caller's
	 *        transaction: the job becomes visible only if the transaction commits
	 * @returns {Promise<{ jobId: string, deduplicated: boolean }>}
	 */
	async enqueue(name, payload = {}, options = {}) {
		if (typeof name !== 'string' || name === '') throw new Error('enqueue: job name is required');
		const session = options.session ?? null;
		const dedupeKey = options.dedupeKey ?? null;

		if (dedupeKey) {
			// Checked up-front because a duplicate key error would abort the caller's transaction.
			const existing = await Job.findOne({ dedupeKey }).select('_id').session(session).lean();
			if (existing) return { jobId: existing._id, deduplicated: true };
		}

		const now = Date.now();
		const runAt = options.runAt ?? new Date(now + Math.max(0, options.delayMs ?? 0));
		const doc = {
			_id: newId('job'),
			name,
			payload: payload ?? {},
			status: JobStatus.QUEUED,
			priority: options.priority ?? 0,
			runAt,
			attempts: 0,
			maxAttempts: Math.max(1, options.maxAttempts ?? DEFAULT_JOB_MAX_ATTEMPTS),
			backoff: { ...DEFAULT_JOB_BACKOFF, ...(options.backoff || {}) },
			dedupeKey,
		};

		try {
			await Job.create([doc], session ? { session } : undefined);
		} catch (error) {
			if (dedupeKey && !session && isDuplicateKeyError(error)) {
				const existing = await Job.findOne({ dedupeKey }).select('_id').lean();
				if (existing) return { jobId: existing._id, deduplicated: true };
			}
			throw error;
		}

		// Same-process fast path: wake the worker instead of waiting for the next poll.
		if (!session && runAt.getTime() <= now && this.wake) this.wake();
		return { jobId: doc._id, deduplicated: false };
	}

	/**
	 * Declares a recurring job: one document per name that is re-queued `everyMs` after each run
	 * (whether it succeeded or failed). Safe to call on every boot and from several instances.
	 * @param {string} name JobNames value
	 * @param {number} everyMs interval in milliseconds (>= 10)
	 * @param {object} [payload]
	 */
	async schedule(name, everyMs, payload = {}) {
		if (!Number.isFinite(everyMs) || everyMs < 10) throw new Error('schedule: everyMs must be >= 10');
		const dedupeKey = `repeat:${name}`;
		const now = new Date();
		try {
			await this.collection.updateOne(
				{ dedupeKey },
				{
					$set: { name, repeatEveryMs: everyMs, payload: payload ?? {}, updatedAt: now },
					$setOnInsert: {
						_id: newId('job'),
						status: JobStatus.QUEUED,
						priority: 0,
						runAt: now,
						attempts: 0,
						maxAttempts: 1,
						backoff: { ...DEFAULT_JOB_BACKOFF },
						lockedBy: null,
						lockedUntil: null,
						lastError: null,
						result: null,
						startedAt: null,
						completedAt: null,
						failedAt: null,
						expiresAt: null,
						createdAt: now,
					},
				},
				{ upsert: true }
			);
		} catch (error) {
			// Two instances booting at once: the other one created it.
			if (!isDuplicateKeyError(error)) throw error;
		}
	}

	/* ------------------------------------------------------------------ workers */

	/** Starts the worker loop of this process. Idempotent. */
	start() {
		if (this.running) return;
		this.running = true;
		this.loopPromise = this.loop();
		AppLogger.info(
			{ step: StepStatus.JOB_STARTED, reqId: this.workerId },
			{ message: 'job worker started', concurrency: this.concurrency, pollMs: this.pollMs }
		);
	}

	/** @returns {boolean} */
	isRunning() {
		return this.running;
	}

	/**
	 * Graceful stop: no new jobs are claimed, running handlers get `timeoutMs` to finish; what is
	 * still running after that is aborted and handed back to the queue (the aborted run is not
	 * counted as an attempt).
	 * @param {{ timeoutMs?: number }} [options] default 10 s
	 */
	async stop(options = {}) {
		const wasRunning = this.running;
		this.running = false;
		if (this.wake) this.wake();
		if (this.loopPromise) await this.loopPromise.catch(() => undefined);
		this.loopPromise = null;

		if (this.active.size > 0) {
			const timeoutMs = options.timeoutMs ?? 10000;
			let timer;
			const timedOut = await Promise.race([
				Promise.allSettled([...this.active.values()].map((entry) => entry.promise)).then(() => false),
				new Promise((resolve) => {
					timer = setTimeout(() => resolve(true), timeoutMs);
				}),
			]);
			if (timer) clearTimeout(timer);
			if (timedOut) {
				// Hand the jobs back BEFORE signalling the handlers: whatever a handler does after the abort can no
				// longer record an outcome (its guard on lockedBy fails), so the job runs again exactly as queued.
				const entries = [...this.active.values()];
				await this.collection
					.updateMany({ status: JobStatus.ACTIVE, lockedBy: this.workerId }, [
						{
							$set: {
								status: JobStatus.QUEUED,
								runAt: '$$NOW',
								lockedBy: null,
								lockedUntil: null,
								attempts: { $max: [0, { $subtract: ['$attempts', 1] }] },
								updatedAt: '$$NOW',
							},
						},
					])
					.catch((error) => AppLogger.warn({ step: StepStatus.JOB_STALLED, reqId: this.workerId }, { error }));
				for (const entry of entries) entry.abort.abort();
			}
		}
		if (wasRunning) {
			AppLogger.info({ step: StepStatus.JOB_COMPLETED, reqId: this.workerId }, { message: 'job worker stopped' });
		}
	}

	/** @private */
	async loop() {
		while (this.running) {
			try {
				if (Date.now() - this.lastRecoveryAt >= Math.max(1000, Math.floor(this.leaseMs / 2))) {
					await this.recoverStalled();
				}
				while (this.running && this.active.size < this.concurrency) {
					const job = await this.claim([...this.handlers.keys()]);
					if (!job) break;
					this.track(job);
				}
				if (!this.running) break;
				if (this.active.size >= this.concurrency) {
					// Saturated: wait until a slot frees up (or the poll interval passes).
					await Promise.race([...[...this.active.values()].map((entry) => entry.promise), this.idle(this.pollMs)]);
				} else {
					await this.idle(this.pollMs);
				}
			} catch (error) {
				AppLogger.error({ step: StepStatus.UNHANDLED_ERROR, reqId: this.workerId }, { message: 'job loop', error });
				await this.idle(this.pollMs);
			}
		}
	}

	/** @private Sleep that enqueue() / stop() / a finished job can cut short. */
	idle(ms) {
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				if (this.wake === done) this.wake = null;
				resolve();
			};
			const timer = setTimeout(done, ms);
			this.wake = done;
		});
	}

	/** @private */
	track(job) {
		const abort = new AbortController();
		const promise = this.execute(job, abort)
			.catch((error) =>
				AppLogger.error({ step: StepStatus.UNHANDLED_ERROR, reqId: job._id }, { message: 'job execution', error })
			)
			.finally(() => {
				this.active.delete(job._id);
				if (this.wake) this.wake();
			});
		this.active.set(job._id, { promise, abort });
	}

	/** @private Atomically claims one due job for this worker, or returns null. */
	async claim(names, options = {}) {
		if (names.length === 0) return null;
		const now = new Date();
		const filter = { status: JobStatus.QUEUED, name: { $in: names } };
		if (!options.ignoreRunAt) filter.runAt = { $lte: now };
		if (options.excludeIds && options.excludeIds.length > 0) filter._id = { $nin: options.excludeIds };
		if (!options.ignoreRunAt && ++this.claimCount % OVERDUE_CLAIM_EVERY === 0) {
			const overdueSince = new Date(now.getTime() - OVERDUE_AFTER_MS);
			const overdue = await this.take({ ...filter, priority: { $gt: 0 }, runAt: { $lte: overdueSince } }, now);
			if (overdue) return overdue;
		}
		return this.take(filter, now);
	}

	/** @private the first job that matches, now ACTIVE and leased by this worker */
	async take(filter, now) {
		return this.collection.findOneAndUpdate(
			filter,
			{
				$set: {
					status: JobStatus.ACTIVE,
					lockedBy: this.workerId,
					lockedUntil: new Date(now.getTime() + this.leaseMs),
					startedAt: now,
					updatedAt: now,
				},
				$inc: { attempts: 1 },
			},
			{ sort: { priority: 1, runAt: 1 }, returnDocument: 'after' }
		);
	}

	/**
	 * Jobs whose lease expired (worker crashed or hung): re-queue them, or mark them DEAD when
	 * the run that stalled was the last attempt. Recurring jobs are always re-queued.
	 * @returns {Promise<number>} number of jobs recovered
	 */
	async recoverStalled() {
		this.lastRecoveryAt = Date.now();
		const now = new Date();
		const dead = await this.collection.updateMany(
			{
				status: JobStatus.ACTIVE,
				lockedUntil: { $lt: now },
				repeatEveryMs: null,
				$expr: { $gte: ['$attempts', '$maxAttempts'] },
			},
			[
				{
					$set: {
						status: JobStatus.DEAD,
						failedAt: '$$NOW',
						expiresAt: { $add: ['$$NOW', this.deadRetentionMs] },
						lockedBy: null,
						lockedUntil: null,
						updatedAt: '$$NOW',
						lastError: {
							message: 'job stalled: worker lease expired on the final attempt',
							stack: null,
							attempt: '$attempts',
							at: '$$NOW',
						},
					},
				},
			]
		);
		const requeued = await this.collection.updateMany({ status: JobStatus.ACTIVE, lockedUntil: { $lt: now } }, [
			{
				$set: {
					status: JobStatus.QUEUED,
					runAt: '$$NOW',
					lockedBy: null,
					lockedUntil: null,
					updatedAt: '$$NOW',
					lastError: {
						message: 'job stalled: worker lease expired, re-queued',
						stack: null,
						attempt: '$attempts',
						at: '$$NOW',
					},
				},
			},
		]);
		const total = dead.modifiedCount + requeued.modifiedCount;
		if (total > 0) {
			AppLogger.warn(
				{ step: StepStatus.JOB_STALLED, reqId: this.workerId },
				{ dead: dead.modifiedCount, requeued: requeued.modifiedCount }
			);
		}
		return total;
	}

	/** @private Runs the handler of a claimed job and records the outcome. */
	async execute(job, abort = new AbortController()) {
		const handler = this.handlers.get(job.name);
		/** @type {JobContext} */
		const ctx = {
			jobId: job._id,
			name: job.name,
			attempt: job.attempts,
			maxAttempts: job.maxAttempts,
			isLastAttempt: job.repeatEveryMs == null && job.attempts >= job.maxAttempts,
			signal: abort.signal,
		};

		// Heartbeat: keep the lease alive while the handler runs; abort when the lease was lost.
		const heartbeat = setInterval(
			() => {
				this.collection
					.updateOne(
						{ _id: job._id, status: JobStatus.ACTIVE, lockedBy: this.workerId },
						{ $set: { lockedUntil: new Date(Date.now() + this.leaseMs) } }
					)
					.then((result) => {
						if (result.matchedCount === 0) abort.abort();
					})
					.catch((error) => AppLogger.warn({ step: StepStatus.JOB_STALLED, reqId: job._id }, { error }));
			},
			Math.max(20, Math.floor(this.leaseMs / 3))
		);
		heartbeat.unref();

		try {
			if (!handler) throw new UnrecoverableJobError(`no handler registered for job "${job.name}"`);
			const result = await handler(job.payload, ctx);
			clearInterval(heartbeat);
			await this.complete(job, result);
		} catch (error) {
			clearInterval(heartbeat);
			await this.fail(job, error);
		}
	}

	/** @private */
	async complete(job, result) {
		const now = new Date();
		const guard = { _id: job._id, status: JobStatus.ACTIVE, lockedBy: this.workerId };
		if (job.repeatEveryMs != null) {
			await this.collection.updateOne(guard, {
				$set: {
					status: JobStatus.QUEUED,
					runAt: new Date(now.getTime() + job.repeatEveryMs),
					attempts: 0,
					lockedBy: null,
					lockedUntil: null,
					completedAt: now,
					lastError: null,
					updatedAt: now,
				},
			});
			return;
		}
		const done = {
			status: JobStatus.COMPLETED,
			completedAt: now,
			expiresAt: new Date(now.getTime() + this.completedRetentionMs),
			lockedBy: null,
			lockedUntil: null,
			updatedAt: now,
		};
		try {
			await this.collection.updateOne(guard, { $set: { ...done, result: result === undefined ? null : result } });
		} catch {
			// The handler returned something BSON cannot store; the job itself succeeded.
			await this.collection.updateOne(guard, { $set: { ...done, result: null } });
		}
	}

	/** @private */
	async fail(job, rawError) {
		const now = new Date();
		const error = rawError instanceof Error ? rawError : new Error(String(rawError));
		const lastError = {
			message: String(error.message).slice(0, 2000),
			stack: error.stack ? String(error.stack).slice(0, 8000) : null,
			attempt: job.attempts,
			at: now,
		};
		const guard = { _id: job._id, status: JobStatus.ACTIVE, lockedBy: this.workerId };
		const logData = { reqId: job._id };

		if (job.repeatEveryMs != null) {
			await this.collection.updateOne(guard, {
				$set: {
					status: JobStatus.QUEUED,
					runAt: new Date(now.getTime() + job.repeatEveryMs),
					attempts: 0,
					lockedBy: null,
					lockedUntil: null,
					lastError,
					updatedAt: now,
				},
			});
			AppLogger.warn({ ...logData, step: StepStatus.JOB_RETRY_SCHEDULED }, { name: job.name, error: error.message });
			return;
		}

		const exhausted = job.attempts >= job.maxAttempts || error instanceof UnrecoverableJobError;
		if (exhausted) {
			await this.collection.updateOne(guard, {
				$set: {
					status: JobStatus.DEAD,
					failedAt: now,
					expiresAt: new Date(now.getTime() + this.deadRetentionMs),
					lockedBy: null,
					lockedUntil: null,
					lastError,
					updatedAt: now,
				},
			});
			AppLogger.error(
				{ ...logData, step: StepStatus.JOB_DEAD },
				{ name: job.name, attempts: job.attempts, error: error.message }
			);
			return;
		}

		const later = error instanceof RetryJobLater;
		const delayMs = later ? error.delayMs : computeBackoffMs(job.backoff, job.attempts);
		await this.collection.updateOne(guard, {
			$set: {
				status: JobStatus.QUEUED,
				runAt: new Date(now.getTime() + delayMs),
				lockedBy: null,
				lockedUntil: null,
				lastError,
				updatedAt: now,
			},
		});
		if (!later) {
			AppLogger.warn(
				{ ...logData, step: StepStatus.JOB_RETRY_SCHEDULED },
				{
					name: job.name,
					attempt: job.attempts,
					maxAttempts: job.maxAttempts,
					retryInMs: delayMs,
					error: error.message,
				}
			);
		}
	}

	/* ------------------------------------------------------------------ tooling */

	/**
	 * Runs queued jobs in the calling process until none is left. For tests and scripts: nothing
	 * runs by itself there because the worker loop is not started.
	 * @param {{ ignoreRunAt?: boolean, maxJobs?: number, names?: string[] }} [options]
	 *        ignoreRunAt: also run jobs that are delayed (retry delays, poll delays);
	 *        maxJobs: safety stop (default 1000); names: restrict to these job names
	 * @returns {Promise<number>} number of job runs executed
	 */
	async runUntilIdle(options = {}) {
		const maxJobs = options.maxJobs ?? 1000;
		const names = options.names ?? [...this.handlers.keys()];
		const ranRecurring = [];
		let count = 0;
		for (;;) {
			const job = await this.claim(names, { ignoreRunAt: options.ignoreRunAt, excludeIds: ranRecurring });
			if (!job) return count;
			if (count >= maxJobs) {
				// Put it back untouched and fail loudly: almost certainly a job that re-enqueues itself forever.
				await this.collection.updateOne(
					{ _id: job._id, lockedBy: this.workerId },
					{ $set: { status: JobStatus.QUEUED, lockedBy: null, lockedUntil: null }, $inc: { attempts: -1 } }
				);
				throw new Error(`runUntilIdle: exceeded maxJobs=${maxJobs} (last job "${job.name}")`);
			}
			// A recurring job runs at most once per call, otherwise ignoreRunAt would never go idle.
			if (job.repeatEveryMs != null) ranRecurring.push(job._id);
			await this.execute(job);
			count++;
		}
	}

	/** @returns {Promise<object|null>} the job document (lean) */
	async getJob(jobId) {
		return Job.findById(jobId).lean().exec();
	}

	/** @returns {Promise<boolean>} true while the job with this dedupeKey is QUEUED or ACTIVE (not finished, not DEAD) */
	async hasLiveJob(dedupeKey) {
		const live = await Job.exists({ dedupeKey, status: { $in: [JobStatus.QUEUED, JobStatus.ACTIVE] } });
		return Boolean(live);
	}

	/**
	 * Puts a DEAD job back in the queue with a fresh attempt counter.
	 * @returns {Promise<object>} the updated job
	 * @throws {ApiError} 404 NOT_FOUND, 409 JOB_NOT_RETRYABLE
	 */
	async retry(jobId) {
		const now = new Date();
		const updated = await this.collection.findOneAndUpdate(
			{ _id: jobId, status: JobStatus.DEAD },
			{
				$set: {
					status: JobStatus.QUEUED,
					runAt: now,
					attempts: 0,
					failedAt: null,
					expiresAt: null,
					lockedBy: null,
					lockedUntil: null,
					updatedAt: now,
				},
			},
			{ returnDocument: 'after' }
		);
		if (updated) {
			if (this.wake) this.wake();
			return updated;
		}
		const existing = await this.getJob(jobId);
		if (!existing) throw ApiError.notFound('Job not found', ErrorCodes.NOT_FOUND, { resource: 'Job', id: jobId });
		throw ApiError.conflict(`Job is ${existing.status}; only DEAD jobs can be retried`, ErrorCodes.JOB_NOT_RETRYABLE, {
			status: existing.status,
		});
	}

	/**
	 * @returns {Promise<{ byStatus: Record<string, number>, ready: number, delayed: number, workerRunning: boolean }>}
	 *          ready = QUEUED and due now; delayed = QUEUED with a future runAt
	 */
	async stats() {
		const now = new Date();
		const [groups, ready] = await Promise.all([
			Job.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
			Job.countDocuments({ status: JobStatus.QUEUED, runAt: { $lte: now } }),
		]);
		const byStatus = Object.fromEntries(Object.values(JobStatus).map((status) => [status, 0]));
		for (const group of groups) {
			if (group._id in byStatus) byStatus[group._id] = group.count;
		}
		return {
			byStatus,
			ready,
			delayed: Math.max(0, byStatus[JobStatus.QUEUED] - ready),
			workerRunning: this.running,
		};
	}
}

module.exports = {
	MongoJobQueue,
	UnrecoverableJobError,
	RetryJobLater,
	computeBackoffMs,
	DEFAULT_JOB_MAX_ATTEMPTS,
	DEFAULT_JOB_BACKOFF,
};
