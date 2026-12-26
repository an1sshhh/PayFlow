const mongoose = require('mongoose');

const { MongoJobQueue, UnrecoverableJobError, RetryJobLater, computeBackoffMs } = require('./index.js');
const { useTestDb, clearTestDb } = require('../../../tests/helpers');
const { withTransaction } = require('../../database/index.js');
const Job = require('../../database/models/job.js');
const { JobStatus } = require('../../types/jobNames.js');
const { sleep } = require('../utils/sleep.js');

// A long lease: only the tests about stalled jobs use a short one (their own queue instance).
const FAST = { pollMs: 20, leaseMs: 15000, concurrency: 3 };
// Some timestamps are taken from the database clock: allow a small difference to this process.
const CLOCK_SKEW_MS = 2000;

async function waitFor(predicate, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await predicate()) return;
		await sleep(15);
	}
	throw new Error('waitFor: condition not met in time');
}

describe('computeBackoffMs', () => {
	const noJitter = () => 0.5; // factor 1

	it('doubles per attempt and respects the cap', () => {
		const policy = { type: 'exponential', delayMs: 1000, maxDelayMs: 10000, jitter: 0.2 };
		expect(computeBackoffMs(policy, 1, noJitter)).toBe(1000);
		expect(computeBackoffMs(policy, 2, noJitter)).toBe(2000);
		expect(computeBackoffMs(policy, 3, noJitter)).toBe(4000);
		expect(computeBackoffMs(policy, 4, noJitter)).toBe(8000);
		expect(computeBackoffMs(policy, 5, noJitter)).toBe(10000);
		expect(computeBackoffMs(policy, 50, noJitter)).toBe(10000);
	});

	it('keeps the delay constant for a fixed policy', () => {
		const policy = { type: 'fixed', delayMs: 300, maxDelayMs: 10000, jitter: 0 };
		expect(computeBackoffMs(policy, 1)).toBe(300);
		expect(computeBackoffMs(policy, 7)).toBe(300);
	});

	it('applies jitter within +- the configured fraction', () => {
		const policy = { type: 'exponential', delayMs: 1000, maxDelayMs: 60000, jitter: 0.2 };
		expect(computeBackoffMs(policy, 1, () => 0)).toBe(800);
		expect(computeBackoffMs(policy, 1, () => 1)).toBe(1200);
		for (let i = 0; i < 200; i++) {
			const delay = computeBackoffMs(policy, 3);
			expect(delay).toBeGreaterThanOrEqual(3200);
			expect(delay).toBeLessThanOrEqual(4800);
		}
	});
});

describe('MongoJobQueue', () => {
	useTestDb();

	let queue;

	beforeEach(async () => {
		await clearTestDb();
		queue = new MongoJobQueue(FAST);
	});

	afterEach(async () => {
		await queue.stop({ timeoutMs: 500 });
	});

	it('runs an enqueued job with its payload and marks it COMPLETED', async () => {
		const seen = [];
		queue.registerHandler('test.echo', async (payload, ctx) => {
			seen.push({ payload, attempt: ctx.attempt, name: ctx.name });
			return { echoed: payload.value };
		});

		const { jobId, deduplicated } = await queue.enqueue('test.echo', { value: 42 });
		expect(deduplicated).toBe(false);
		expect(await queue.runUntilIdle()).toBe(1);

		expect(seen).toEqual([{ payload: { value: 42 }, attempt: 1, name: 'test.echo' }]);
		const job = await queue.getJob(jobId);
		expect(job).toMatchObject({ status: JobStatus.COMPLETED, attempts: 1, result: { echoed: 42 }, lockedBy: null });
		expect(job.expiresAt).toBeInstanceOf(Date);
	});

	it('rejects a second handler for the same job name', () => {
		queue.registerHandler('test.once', async () => {});
		expect(() => queue.registerHandler('test.once', async () => {})).toThrow(/already registered/);
	});

	it('does not run a delayed job before it is due', async () => {
		let runs = 0;
		queue.registerHandler('test.delayed', async () => {
			runs++;
		});

		await queue.enqueue('test.delayed', {}, { delayMs: 60000 });
		expect(await queue.runUntilIdle()).toBe(0);
		expect(runs).toBe(0);

		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(1);
		expect(runs).toBe(1);
	});

	it('de-duplicates on dedupeKey, also after the first job completed', async () => {
		let runs = 0;
		queue.registerHandler('test.dedupe', async () => {
			runs++;
		});

		const first = await queue.enqueue('test.dedupe', { n: 1 }, { dedupeKey: 'dedupe:1' });
		const second = await queue.enqueue('test.dedupe', { n: 2 }, { dedupeKey: 'dedupe:1' });
		expect(second).toEqual({ jobId: first.jobId, deduplicated: true });

		await queue.runUntilIdle();
		const third = await queue.enqueue('test.dedupe', { n: 3 }, { dedupeKey: 'dedupe:1' });
		expect(third.deduplicated).toBe(true);
		expect(runs).toBe(1);
		expect(await Job.countDocuments({ name: 'test.dedupe' })).toBe(1);
	});

	it('creates one job when many producers race on the same dedupeKey', async () => {
		const results = await Promise.all(
			Array.from({ length: 15 }, (_, i) => queue.enqueue('test.race', { i }, { dedupeKey: 'dedupe:race' }))
		);
		expect(new Set(results.map((result) => result.jobId)).size).toBe(1);
		expect(results.filter((result) => !result.deduplicated)).toHaveLength(1);
		expect(await Job.countDocuments({ dedupeKey: 'dedupe:race' })).toBe(1);
	});

	it('retries a failing job with exponential backoff and succeeds on a later attempt', async () => {
		const attempts = [];
		queue.registerHandler('test.flaky', async (payload, ctx) => {
			attempts.push(ctx.attempt);
			if (ctx.attempt < 3) throw new Error(`fail ${ctx.attempt}`);
			return 'done';
		});

		const backoff = { type: 'exponential', delayMs: 60000, maxDelayMs: 600000, jitter: 0 };
		const { jobId } = await queue.enqueue('test.flaky', {}, { maxAttempts: 5, backoff });

		// Attempt 1 fails -> re-queued one base delay (60 s) after the failure.
		let before = Date.now();
		expect(await queue.runUntilIdle()).toBe(1);
		let after = Date.now();
		let job = await queue.getJob(jobId);
		expect(job).toMatchObject({ status: JobStatus.QUEUED, attempts: 1 });
		expect(job.lastError).toMatchObject({ message: 'fail 1', attempt: 1 });
		expect(job.runAt.getTime()).toBeGreaterThanOrEqual(before + 60000 - CLOCK_SKEW_MS);
		expect(job.runAt.getTime()).toBeLessThanOrEqual(after + 60000 + CLOCK_SKEW_MS);

		// Not due yet.
		expect(await queue.runUntilIdle()).toBe(0);

		// Attempt 2 fails -> the delay doubles.
		await Job.updateOne({ _id: jobId }, { $set: { runAt: new Date(Date.now() - 1000) } });
		before = Date.now();
		expect(await queue.runUntilIdle()).toBe(1);
		after = Date.now();
		job = await queue.getJob(jobId);
		expect(job.runAt.getTime()).toBeGreaterThanOrEqual(before + 120000 - CLOCK_SKEW_MS);
		expect(job.runAt.getTime()).toBeLessThanOrEqual(after + 120000 + CLOCK_SKEW_MS);

		// Attempt 3 succeeds.
		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(1);
		job = await queue.getJob(jobId);
		expect(job).toMatchObject({ status: JobStatus.COMPLETED, attempts: 3, result: 'done' });
		expect(attempts).toEqual([1, 2, 3]);
	});

	it('moves a job to DEAD after maxAttempts and can retry it', async () => {
		const contexts = [];
		queue.registerHandler('test.doomed', async (payload, ctx) => {
			contexts.push({ attempt: ctx.attempt, isLastAttempt: ctx.isLastAttempt });
			throw new Error('always fails');
		});

		const { jobId } = await queue.enqueue('test.doomed', {}, { maxAttempts: 3, backoff: { delayMs: 10, jitter: 0 } });
		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(3);

		let job = await queue.getJob(jobId);
		expect(job).toMatchObject({ status: JobStatus.DEAD, attempts: 3 });
		expect(job.failedAt).toBeInstanceOf(Date);
		expect(job.lastError.message).toBe('always fails');
		expect(contexts).toEqual([
			{ attempt: 1, isLastAttempt: false },
			{ attempt: 2, isLastAttempt: false },
			{ attempt: 3, isLastAttempt: true },
		]);

		// A DEAD job is not picked up again by itself.
		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(0);

		job = await queue.retry(jobId);
		expect(job).toMatchObject({ status: JobStatus.QUEUED, attempts: 0 });
		await expect(queue.retry(jobId)).rejects.toMatchObject({ statusCode: 409, code: 'JOB_NOT_RETRYABLE' });
		await expect(queue.retry('job_missing')).rejects.toMatchObject({ statusCode: 404 });
	});

	it('kills a job immediately on UnrecoverableJobError', async () => {
		queue.registerHandler('test.fatal', async () => {
			throw new UnrecoverableJobError('bad payload');
		});
		const { jobId } = await queue.enqueue('test.fatal', {}, { maxAttempts: 5 });
		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(1);
		expect(await queue.getJob(jobId)).toMatchObject({ status: JobStatus.DEAD, attempts: 1 });
	});

	it('honours RetryJobLater with the delay chosen by the handler', async () => {
		queue.registerHandler('test.poll', async (payload, ctx) => {
			if (ctx.attempt < 2) throw new RetryJobLater(30000);
			return 'resolved';
		});
		const { jobId } = await queue.enqueue('test.poll', {}, { maxAttempts: 4 });

		const before = Date.now();
		expect(await queue.runUntilIdle()).toBe(1);
		const after = Date.now();
		const job = await queue.getJob(jobId);
		expect(job.status).toBe(JobStatus.QUEUED);
		expect(job.runAt.getTime()).toBeGreaterThanOrEqual(before + 30000 - CLOCK_SKEW_MS);
		expect(job.runAt.getTime()).toBeLessThanOrEqual(after + 30000 + CLOCK_SKEW_MS);

		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(1);
		expect(await queue.getJob(jobId)).toMatchObject({ status: JobStatus.COMPLETED, attempts: 2 });
	});

	it('claims atomically: competing workers run every job exactly once', async () => {
		const executions = new Map();
		const handler = async (payload) => {
			executions.set(payload.n, (executions.get(payload.n) || 0) + 1);
			await sleep(3);
		};
		const workers = Array.from({ length: 4 }, () => new MongoJobQueue(FAST));
		workers.forEach((worker) => worker.registerHandler('test.claim', handler));

		const total = 40;
		await Promise.all(Array.from({ length: total }, (_, n) => queue.enqueue('test.claim', { n })));

		const counts = await Promise.all(workers.map((worker) => worker.runUntilIdle()));

		expect(counts.reduce((sum, count) => sum + count, 0)).toBe(total);
		expect(executions.size).toBe(total);
		expect([...executions.values()].every((count) => count === 1)).toBe(true);
		expect(await Job.countDocuments({ status: JobStatus.COMPLETED })).toBe(total);
	});

	it('a backlog of priority 0 jobs delays an overdue low-priority job but never starves it', async () => {
		const order = [];
		queue.registerHandler('test.urgent', async () => order.push('urgent'));
		queue.registerHandler('test.poll', async () => order.push('poll'));
		const ago = (ms) => ({ runAt: new Date(Date.now() - ms) });
		for (let n = 0; n < 12; n++) await queue.enqueue('test.urgent', {}, ago(3600 * 1000));
		for (let n = 0; n < 2; n++) await queue.enqueue('test.poll', {}, { priority: 10, ...ago(60 * 1000) });
		await queue.runUntilIdle();
		expect(order.filter((name) => name === 'poll')).toHaveLength(2);
		expect(order.lastIndexOf('poll')).toBeLessThan(8);

		// Not overdue yet: after every other job.
		order.length = 0;
		await queue.enqueue('test.poll', {}, { priority: 10 });
		for (let n = 0; n < 6; n++) await queue.enqueue('test.urgent');
		await queue.runUntilIdle();
		expect(order.at(-1)).toBe('poll');
	});

	it('enqueues inside a transaction: the job exists only if the transaction commits', async () => {
		queue.registerHandler('test.tx', async () => {});

		await expect(
			withTransaction(async (session) => {
				await queue.enqueue('test.tx', { rolledBack: true }, { session });
				throw new Error('abort');
			})
		).rejects.toThrow('abort');
		expect(await Job.countDocuments({ name: 'test.tx' })).toBe(0);

		await withTransaction(async (session) => {
			await queue.enqueue('test.tx', { committed: true }, { session, dedupeKey: 'tx:1' });
		});
		expect(await Job.countDocuments({ name: 'test.tx' })).toBe(1);
		expect(await queue.runUntilIdle()).toBe(1);
	});

	it('recovers a stalled job whose worker died (lease expired)', async () => {
		const crashed = new MongoJobQueue({ ...FAST, leaseMs: 40 });
		crashed.registerHandler('test.stalled', async () => {});
		const { jobId } = await queue.enqueue('test.stalled', {}, { maxAttempts: 2 });

		// Simulate a worker that claimed the job and then died: claim without executing.
		const claimed = await crashed.claim(['test.stalled']);
		expect(claimed._id).toBe(jobId);
		await sleep(90);

		expect(await queue.recoverStalled()).toBe(1);
		expect(await queue.getJob(jobId)).toMatchObject({ status: JobStatus.QUEUED, attempts: 1, lockedBy: null });

		// The same thing on the final attempt kills the job instead of looping forever.
		await crashed.claim(['test.stalled']);
		await sleep(90);
		expect(await queue.recoverStalled()).toBe(1);
		expect(await queue.getJob(jobId)).toMatchObject({ status: JobStatus.DEAD, attempts: 2 });
	});

	it('does not let a worker that lost its lease overwrite the outcome', async () => {
		const slow = new MongoJobQueue({ ...FAST, leaseMs: 60000 });
		let release;
		const gate = new Promise((resolve) => {
			release = resolve;
		});
		slow.registerHandler('test.lease', async () => {
			await gate;
			return 'late result';
		});
		const { jobId } = await queue.enqueue('test.lease', {});

		const running = slow.runUntilIdle();
		await waitFor(async () => (await queue.getJob(jobId)).status === JobStatus.ACTIVE);

		// Another worker takes the job over (as recoverStalled + claim would after a lease expiry).
		await Job.updateOne({ _id: jobId }, { $set: { lockedBy: 'wrk_other', status: JobStatus.ACTIVE } });
		release();
		await running;

		const job = await queue.getJob(jobId);
		expect(job.status).toBe(JobStatus.ACTIVE);
		expect(job.lockedBy).toBe('wrk_other');
		expect(job.result).toBeNull();
	});

	it('runs jobs in the background worker loop and stops gracefully', async () => {
		const done = [];
		queue.registerHandler('test.loop', async (payload) => {
			await sleep(30);
			done.push(payload.n);
		});

		queue.start();
		expect(queue.isRunning()).toBe(true);
		await Promise.all([1, 2, 3, 4, 5].map((n) => queue.enqueue('test.loop', { n })));
		await waitFor(() => done.length === 5);

		// A job that is running when stop() is called is allowed to finish.
		await queue.enqueue('test.loop', { n: 6 });
		await waitFor(async () => (await Job.countDocuments({ status: JobStatus.ACTIVE })) === 1);
		await queue.stop({ timeoutMs: 2000 });

		expect(queue.isRunning()).toBe(false);
		expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6]);
		expect(await Job.countDocuments({ status: JobStatus.COMPLETED })).toBe(6);

		// Nothing is claimed after stop().
		await queue.enqueue('test.loop', { n: 7 });
		await sleep(80);
		expect(await Job.countDocuments({ status: JobStatus.QUEUED })).toBe(1);
	});

	it('hands a job back to the queue when stop() times out, without counting the attempt', async () => {
		queue.registerHandler('test.hang', async (payload, ctx) => {
			await new Promise((resolve) => ctx.signal.addEventListener('abort', resolve));
		});
		const { jobId } = await queue.enqueue('test.hang', {});
		queue.start();
		await waitFor(async () => (await queue.getJob(jobId)).status === JobStatus.ACTIVE);

		await queue.stop({ timeoutMs: 50 });

		expect(await queue.getJob(jobId)).toMatchObject({ status: JobStatus.QUEUED, attempts: 0, lockedBy: null });
	});

	it('re-queues a recurring job after every run, also when it fails', async () => {
		let runs = 0;
		queue.registerHandler('test.recurring', async () => {
			runs++;
			if (runs === 2) throw new Error('second run fails');
		});

		await queue.schedule('test.recurring', 60000, { scope: 'all' });
		await queue.schedule('test.recurring', 30000, { scope: 'all' }); // idempotent: updates the interval
		expect(await Job.countDocuments({ name: 'test.recurring' })).toBe(1);

		const before = Date.now();
		expect(await queue.runUntilIdle()).toBe(1);
		let job = await Job.findOne({ name: 'test.recurring' }).lean();
		expect(job).toMatchObject({ status: JobStatus.QUEUED, attempts: 0, repeatEveryMs: 30000 });
		expect(job.runAt.getTime()).toBeGreaterThanOrEqual(before + 30000 - CLOCK_SKEW_MS);

		// runUntilIdle runs a recurring job at most once per call.
		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(1);
		job = await Job.findOne({ name: 'test.recurring' }).lean();
		expect(job.status).toBe(JobStatus.QUEUED);
		expect(job.lastError.message).toBe('second run fails');
		expect(runs).toBe(2);
	});

	it('reports queue statistics', async () => {
		queue.registerHandler('test.stats', async () => {});
		await queue.enqueue('test.stats', {});
		await queue.enqueue('test.stats', {}, { delayMs: 60000 });
		await queue.runUntilIdle();

		const stats = await queue.stats();
		expect(stats.byStatus).toMatchObject({ QUEUED: 1, ACTIVE: 0, COMPLETED: 1, DEAD: 0 });
		expect(stats).toMatchObject({ ready: 0, delayed: 1, workerRunning: false });
	});

	it('leaves jobs without a registered handler in the queue', async () => {
		const { jobId } = await queue.enqueue('test.unknown', {});
		expect(await queue.runUntilIdle()).toBe(0);
		expect(await queue.getJob(jobId)).toMatchObject({ status: JobStatus.QUEUED, attempts: 0 });
		expect(mongoose.connection.readyState).toBe(1);
	});
});
