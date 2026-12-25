const { syncGatewayTransactions } = require('./transactionSync.js');
const { useTestDb, clearTestDb, createGateways } = require('../../../tests/helpers');
const Job = require('../../database/models/job.js');
const { queue } = require('../../shared/queue/index.js');
const { registerJobs, scheduleRecurringJobs } = require('../../shared/queue/RegisterJobs.js');
const { newId } = require('../../shared/utils/ids.js');
const { JobNames } = require('../../types/jobNames.js');

// What the sync reads from Razorpay is covered by tests/razorpay.test.js and tests/merchantAccounts.test.js.
describe('transaction sync', () => {
	useTestDb();
	beforeAll(() => registerJobs());
	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
	});

	it('refuses an unknown gateway and an invalid period', async () => {
		expect(await syncGatewayTransactions({ gatewayCodes: ['nope'] })).toMatchObject({
			success: false,
			statusCode: 404,
			code: 'GATEWAY_NOT_FOUND',
		});
		const day = (value) => new Date(`2026-${value}T00:00:00.000Z`);
		for (const [periodStart, periodEnd] of [
			[day('02-02'), day('02-01')],
			[day('01-01'), day('03-01')],
		]) {
			expect(await syncGatewayTransactions({ periodStart, periodEnd })).toMatchObject({
				success: false,
				statusCode: 400,
				code: 'VALIDATION_ERROR',
			});
		}
	});

	it('is one recurring job, also in a database that already stores it', async () => {
		// As an earlier version stored it.
		await queue.schedule('reconciliation.sync_transactions', 60 * 60 * 1000);
		await scheduleRecurringJobs();
		await scheduleRecurringJobs();
		const jobs = await Job.find({ name: JobNames.GATEWAY_TRANSACTIONS_SYNC }).lean();
		expect(jobs).toEqual([expect.objectContaining({ status: 'QUEUED', repeatEveryMs: 60 * 60 * 1000 })]);

		await queue.runUntilIdle({ names: [JobNames.GATEWAY_TRANSACTIONS_SYNC] });
		const ran = await Job.findById(jobs[0]._id).lean();
		expect(ran).toMatchObject({ status: 'QUEUED', lastError: null, completedAt: expect.any(Date) });
	});

	it('a stored reconciliation.run job of an earlier version is never claimed', async () => {
		const { jobId } = await queue.enqueue('reconciliation.run', { reportId: newId('event') });
		expect(await queue.runUntilIdle({ ignoreRunAt: true })).toBe(0);
		expect(await queue.getJob(jobId)).toMatchObject({ status: 'QUEUED', attempts: 0 });
	});
});
