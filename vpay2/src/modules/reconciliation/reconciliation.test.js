const service = require('./service.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	asUser,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const ActivityLog = require('../../database/models/activityLog.js');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const ReconciliationDiscrepancy = require('../../database/models/reconciliationDiscrepancy.js');
const ReconciliationReport = require('../../database/models/reconciliationReport.js');
const Refund = require('../../database/models/refund.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { queue, RetryJobLater } = require('../../shared/queue/index.js');
const { newId, randomString } = require('../../shared/utils/ids.js');
const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { JobNames } = require('../../types/jobNames.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const ledgerService = require('../ledger/service.js');

const GATEWAY = 'sim_bravo';

/** A captured payment as the payment module leaves it: payment, winning gateway row, ledger postings. */
async function capturedPayment(
	merchantId,
	{ amount = 500000, fee = 10000, gatewayCode = GATEWAY, ledger = true } = {}
) {
	const gatewayRef = `simb_${randomString(18)}`;
	const payment = await createPayment(merchantId, {
		amount,
		gatewayCode,
		gatewayRef,
		fees: { gatewayFee: fee, platformFee: 1250, totalFee: fee + 1250 },
	});
	const row = await GatewayTransaction.create({
		gatewayCode,
		kind: GatewayTxnKind.PAYMENT,
		gatewayRef,
		paymentId: payment._id,
		attemptId: newId('paymentAttempt'),
		merchantId,
		method: 'card',
		currency: 'INR',
		amount,
		amountCaptured: amount,
		fee,
		status: GatewayTxnStatus.CAPTURED,
		authorizedAt: new Date(),
		capturedAt: new Date(),
	});
	if (ledger) {
		await ledgerService.postCapture({
			paymentId: payment._id,
			merchantId,
			gatewayCode,
			currency: 'INR',
			amount,
			gatewayFee: fee,
			platformFee: 1250,
		});
	}
	return { payment, row: row.toObject() };
}

async function processedRefund(payment, amount, { gatewayRow = true, ledger = true } = {}) {
	const gatewayRefundRef = `simb_rf_${randomString(18)}`;
	const refund = await Refund.create({
		paymentId: payment._id,
		merchantId: payment.merchantId,
		gatewayCode: payment.gatewayCode,
		gatewayRef: payment.gatewayRef,
		gatewayRefundRef,
		amount,
		currency: 'INR',
		status: RefundStatus.PROCESSED,
		processedAt: new Date(),
		createdBy: { type: 'system', id: 'test' },
	});
	if (gatewayRow) {
		await GatewayTransaction.create({
			gatewayCode: payment.gatewayCode,
			kind: GatewayTxnKind.REFUND,
			gatewayRef: payment.gatewayRef,
			gatewayRefundRef,
			paymentId: payment._id,
			refundId: refund._id,
			merchantId: payment.merchantId,
			currency: 'INR',
			amount,
			status: GatewayTxnStatus.PROCESSED,
			processedAt: new Date(),
		});
	}
	if (ledger) {
		await ledgerService.postRefund({
			refundId: refund._id,
			paymentId: payment._id,
			merchantId: payment.merchantId,
			gatewayCode: payment.gatewayCode,
			currency: 'INR',
			amount,
		});
	}
	return refund.toObject();
}

/** Queues a run through the API and executes its job; returns the finished report. */
async function runAndWait(superAdmin, body = { gatewayCodes: [GATEWAY] }) {
	const res = await asUser(superAdmin).post('/core/reconciliation/run').send(body);
	expect(res.status).toBe(202);
	await queue.runUntilIdle({ names: [JobNames.RECONCILIATION_RUN] });
	return (await asUser(superAdmin).get(`/core/reconciliation/reports/${res.body.data.id}`)).body.data;
}

describe('reconciliation', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let team;
	let superAdmin;
	let admin;

	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		[team, superAdmin, admin] = await Promise.all([createMerchantWithTeam(), createSuperAdmin(), createAdmin()]);
	});

	describe('POST /core/reconciliation/run', () => {
		it('queues a report and a job (202), then the job completes it', async () => {
			await capturedPayment(team.merchant._id);

			const res = await asUser(superAdmin).post('/core/reconciliation/run').send({});

			expect(res.status).toBe(202);
			expect(res.body.data).toMatchObject({
				status: 'QUEUED',
				gatewayCodes: ['sim_alpha', 'sim_bravo', 'sim_charlie'],
				triggeredBy: superAdmin._id,
			});
			expect(res.body.data.jobId).toMatch(/^job_/);
			const period = new Date(res.body.data.periodEnd) - new Date(res.body.data.periodStart);
			expect(period).toBe(24 * 3600000);
			const job = await queue.getJob(res.body.data.jobId);
			expect(job).toMatchObject({
				name: JobNames.RECONCILIATION_RUN,
				payload: { reportId: res.body.data.id },
				maxAttempts: 3,
			});
			expect(await ActivityLog.countDocuments({ action: 'reconciliation.started' })).toBe(1);

			await queue.runUntilIdle({ names: [JobNames.RECONCILIATION_RUN] });
			const report = await ReconciliationReport.findById(res.body.data.id).lean();
			expect(report.status).toBe('COMPLETED');
			expect(report.startedAt).toBeInstanceOf(Date);
			expect(report.completedAt).toBeInstanceOf(Date);
			expect(report.summary.byGateway.map((item) => item.gatewayCode)).toEqual([
				'sim_alpha',
				'sim_bravo',
				'sim_charlie',
			]);
		});

		it('reports a clean period as fully matched', async () => {
			const first = await capturedPayment(team.merchant._id);
			await capturedPayment(team.merchant._id, { amount: 250000, fee: 5000 });
			await processedRefund(first.payment, 100000);
			// A losing attempt that was voided on the gateway is expected and not a discrepancy.
			await GatewayTransaction.create({
				gatewayCode: GATEWAY,
				gatewayRef: `simb_${randomString(18)}`,
				paymentId: first.payment._id,
				attemptId: newId('paymentAttempt'),
				currency: 'INR',
				amount: 500000,
				status: GatewayTxnStatus.VOIDED,
			});

			const report = await runAndWait(superAdmin);

			expect(report.status).toBe('COMPLETED');
			expect(report.summary.totals).toMatchObject({
				gatewayTransactions: 4,
				matched: 4,
				discrepancies: 0,
				discrepancyAmount: 0,
			});
			expect(Object.values(report.summary.byType).every((count) => count === 0)).toBe(true);
			expect(report.summary.byGateway[0]).toMatchObject({
				gatewayCode: GATEWAY,
				gatewayAmount: 650000,
				internalAmount: 650000,
				differenceAmount: 0,
			});
			expect(report.summary.ledger.balanced).toBe(true);
			expect(await ReconciliationDiscrepancy.countDocuments()).toBe(0);
		});

		it('finds every discrepancy type from crafted fixtures', async () => {
			const merchantId = team.merchant._id;
			const amount = await capturedPayment(merchantId);
			const fee = await capturedPayment(merchantId);
			const status = await capturedPayment(merchantId);
			const duplicate = await capturedPayment(merchantId);
			const missingGateway = await capturedPayment(merchantId);
			const ledgerless = await capturedPayment(merchantId, { ledger: false });
			const refundWithoutRow = await processedRefund(fee.payment, 20000, { gatewayRow: false });

			const inject = (body) => asUser(superAdmin).post('/core/reconciliation/inject-discrepancy').send(body);
			expect((await inject({ type: 'AMOUNT_MISMATCH', paymentId: amount.payment._id })).status).toBe(201);
			expect((await inject({ type: 'FEE_MISMATCH', paymentId: fee.payment._id, delta: 75 })).status).toBe(201);
			expect((await inject({ type: 'STATUS_MISMATCH', paymentId: status.payment._id })).status).toBe(201);
			expect((await inject({ type: 'DUPLICATE', paymentId: duplicate.payment._id })).status).toBe(201);
			expect((await inject({ type: 'MISSING_GATEWAY', paymentId: missingGateway.payment._id })).status).toBe(201);
			const ghost = await inject({ type: 'MISSING_INTERNAL', gatewayCode: GATEWAY, delta: 70000 });
			expect(ghost.status).toBe(201);

			const report = await runAndWait(superAdmin);

			expect(report.status).toBe('COMPLETED');
			expect(report.summary.byType).toEqual({
				MISSING_INTERNAL: 1,
				MISSING_GATEWAY: 2,
				AMOUNT_MISMATCH: 1,
				STATUS_MISMATCH: 1,
				FEE_MISMATCH: 1,
				DUPLICATE_GATEWAY: 1,
				LEDGER_MISMATCH: 1,
			});
			expect(report.summary.bySeverity).toEqual({ LOW: 1, MEDIUM: 1, HIGH: 6 });
			expect(report.summary.totals.discrepancies).toBe(8);

			const found = await ReconciliationDiscrepancy.find({ reportId: report.id }).lean();
			const byType = (type) => found.filter((item) => item.type === type);
			expect(byType('AMOUNT_MISMATCH')[0]).toMatchObject({
				paymentId: amount.payment._id,
				severity: 'HIGH',
				status: 'OPEN',
				internal: { amount: 500000 },
				gateway: { amount: 499900 },
				differenceAmount: -100,
				gatewayTransactionId: amount.row._id,
			});
			expect(byType('FEE_MISMATCH')[0]).toMatchObject({
				paymentId: fee.payment._id,
				severity: 'LOW',
				internal: { fee: 10000 },
				gateway: { fee: 10075 },
				differenceAmount: 75,
			});
			expect(byType('STATUS_MISMATCH')[0]).toMatchObject({
				paymentId: status.payment._id,
				severity: 'MEDIUM',
				internal: { status: 'CAPTURED' },
				gateway: { status: 'FAILED' },
				differenceAmount: 0,
			});
			expect(byType('DUPLICATE_GATEWAY')[0]).toMatchObject({
				paymentId: duplicate.payment._id,
				differenceAmount: 500000,
			});
			expect(byType('MISSING_INTERNAL')[0]).toMatchObject({
				entityType: 'PAYMENT',
				paymentId: ghost.body.data.paymentId,
				gateway: { amount: 70000, status: 'CAPTURED' },
				differenceAmount: 70000,
			});
			const missing = byType('MISSING_GATEWAY');
			expect(missing.map((item) => item.paymentId).sort()).toEqual(
				[missingGateway.payment._id, refundWithoutRow.paymentId].sort()
			);
			expect(missing.find((item) => item.entityType === 'REFUND')).toMatchObject({
				refundId: refundWithoutRow._id,
				differenceAmount: 20000,
			});
			expect(byType('LEDGER_MISMATCH')[0]).toMatchObject({
				paymentId: ledgerless.payment._id,
				differenceAmount: 500000,
				description: expect.stringContaining('no capture entry'),
			});
		});

		it('flags a refund the gateway shows differently and a ledger entry with the wrong amount', async () => {
			const { payment } = await capturedPayment(team.merchant._id);
			const refund = await processedRefund(payment, 40000);
			await GatewayTransaction.updateOne({ refundId: refund._id }, { $set: { amount: 39000 } });
			const other = await processedRefund(payment, 10000);
			await GatewayTransaction.updateOne({ refundId: other._id }, { $set: { status: GatewayTxnStatus.FAILED } });

			const report = await runAndWait(superAdmin);

			const found = await ReconciliationDiscrepancy.find({ reportId: report.id }).lean();
			expect(found).toHaveLength(2);
			expect(found.find((item) => item.type === 'AMOUNT_MISMATCH')).toMatchObject({
				entityType: 'REFUND',
				refundId: refund._id,
				differenceAmount: -1000,
			});
			expect(found.find((item) => item.type === 'STATUS_MISMATCH')).toMatchObject({
				entityType: 'REFUND',
				refundId: other._id,
				gateway: { status: 'FAILED' },
				internal: { status: 'PROCESSED' },
			});
		});

		it('answers 409 RECONCILIATION_IN_PROGRESS for an overlapping run and accepts a disjoint one', async () => {
			const first = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ gatewayCodes: [GATEWAY] });
			expect(first.status).toBe(202);

			const overlapping = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ gatewayCodes: ['sim_charlie', GATEWAY] });
			expect(overlapping.status).toBe(409);
			expect(overlapping.body.error.code).toBe('RECONCILIATION_IN_PROGRESS');

			const disjoint = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ gatewayCodes: ['sim_charlie'] });
			expect(disjoint.status).toBe(202);

			await queue.runUntilIdle({ names: [JobNames.RECONCILIATION_RUN] });
			const again = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ gatewayCodes: [GATEWAY] });
			expect(again.status).toBe(202);
		});

		it('lets only one of many simultaneous overlapping requests through', async () => {
			const responses = await Promise.all(
				Array.from({ length: 5 }, () =>
					asUser(superAdmin)
						.post('/core/reconciliation/run')
						.send({ gatewayCodes: [GATEWAY] })
				)
			);
			expect(responses.filter((res) => res.status === 202)).toHaveLength(1);
			expect(responses.filter((res) => res.status === 409)).toHaveLength(4);
			expect(await ReconciliationReport.countDocuments()).toBe(1);
		});

		it('a run cannot overlap another one holding the gateway lock: it waits, then completes', async () => {
			await capturedPayment(team.merchant._id);
			const queued = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ gatewayCodes: [GATEWAY] });
			const reportId = queued.body.data.id;

			// Another run (another process) is comparing sim_bravo right now.
			const handle = await lockManager.acquire(lockKey.reconciliation(GATEWAY), { ttlMs: 10000 });
			try {
				await expect(service.runReport(reportId, { jobId: 'job_test', isLastAttempt: false })).rejects.toBeInstanceOf(
					RetryJobLater
				);
				await queue.runUntilIdle({ names: [JobNames.RECONCILIATION_RUN] });
				expect((await ReconciliationReport.findById(reportId).lean()).status).toBe('QUEUED');
				expect(await ReconciliationDiscrepancy.countDocuments()).toBe(0);
			} finally {
				await lockManager.release(handle);
			}

			await queue.runUntilIdle({ names: [JobNames.RECONCILIATION_RUN], ignoreRunAt: true });
			expect((await ReconciliationReport.findById(reportId).lean()).status).toBe('COMPLETED');
		});

		it('marks the report FAILED when the lock is still held on the last attempt', async () => {
			const queued = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ gatewayCodes: [GATEWAY] });
			const handle = await lockManager.acquire(lockKey.reconciliation(GATEWAY), { ttlMs: 10000 });
			try {
				const result = await service.runReport(queued.body.data.id, { isLastAttempt: true });
				expect(result.data.status).toBe('FAILED');
			} finally {
				await lockManager.release(handle);
			}
			const report = await ReconciliationReport.findById(queued.body.data.id).lean();
			expect(report).toMatchObject({ status: 'FAILED', error: expect.stringContaining('locked') });
			// A finished report is never run again.
			expect((await service.runReport(report._id, {})).data.skipped).toBe(true);
		});

		it('validates the request', async () => {
			const unknown = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ gatewayCodes: ['nowhere_sim'] });
			expect(unknown.status).toBe(404);
			expect(unknown.body.error.code).toBe('GATEWAY_NOT_FOUND');

			const reversed = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ periodStart: '2026-02-02T00:00:00.000Z', periodEnd: '2026-02-01T00:00:00.000Z' });
			expect(reversed.status).toBe(400);

			const tooLong = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-03-01T00:00:00.000Z' });
			expect(tooLong.status).toBe(400);

			const onlyStart = await asUser(superAdmin)
				.post('/core/reconciliation/run')
				.send({ periodStart: new Date(Date.now() + 86400000).toISOString() });
			expect(onlyStart.status).toBe(400);

			for (const caller of [team.user, admin]) {
				expect((await asUser(caller).post('/core/reconciliation/run').send({})).status).toBe(403);
			}
		});
	});

	describe('reports and discrepancies', () => {
		it('lists and filters reports and discrepancies, and resolves one', async () => {
			const { payment } = await capturedPayment(team.merchant._id);
			await asUser(superAdmin)
				.post('/core/reconciliation/inject-discrepancy')
				.send({ type: 'FEE_MISMATCH', paymentId: payment._id });
			const report = await runAndWait(superAdmin);

			const reports = await asUser(superAdmin).get(
				'/core/reconciliation/reports?status=COMPLETED&gatewayCode=sim_bravo'
			);
			expect(reports.status).toBe(200);
			expect(reports.body.data.map((item) => item.id)).toEqual([report.id]);
			expect((await asUser(superAdmin).get('/core/reconciliation/reports?gatewayCode=sim_alpha')).body.data).toEqual(
				[]
			);

			const ofReport = await asUser(superAdmin).get(
				`/core/reconciliation/reports/${report.id}/discrepancies?type=FEE_MISMATCH`
			);
			expect(ofReport.status).toBe(200);
			expect(ofReport.body.pagination.totalItems).toBe(1);
			const discrepancy = ofReport.body.data[0];

			const all = await asUser(superAdmin).get(
				`/core/reconciliation/discrepancies?paymentId=${payment._id}&severity=LOW`
			);
			expect(all.body.data.map((item) => item.id)).toEqual([discrepancy.id]);
			expect((await asUser(superAdmin).get('/core/reconciliation/discrepancies?type=BOGUS')).status).toBe(400);
			expect((await asUser(superAdmin).get('/core/reconciliation/discrepancies?sort=severity')).status).toBe(400);

			const resolved = await asUser(superAdmin)
				.patch(`/core/reconciliation/discrepancies/${discrepancy.id}`)
				.send({ status: 'RESOLVED', resolutionNote: 'Gateway confirmed the fee change' });
			expect(resolved.status).toBe(200);
			expect(resolved.body.data).toMatchObject({
				status: 'RESOLVED',
				resolutionNote: 'Gateway confirmed the fee change',
				resolvedBy: superAdmin._id,
			});
			expect(resolved.body.data.resolvedAt).toBeTruthy();
			expect(await ActivityLog.countDocuments({ action: 'discrepancy.updated', resourceId: discrepancy.id })).toBe(1);

			const reopened = await asUser(superAdmin)
				.patch(`/core/reconciliation/discrepancies/${discrepancy.id}`)
				.send({ status: 'OPEN' });
			expect(reopened.body.data).toMatchObject({ status: 'OPEN', resolvedBy: null, resolvedAt: null });
			expect((await asUser(superAdmin).get('/core/reconciliation/discrepancies?status=OPEN')).body.data).toHaveLength(
				1
			);

			const badStatus = await asUser(superAdmin)
				.patch(`/core/reconciliation/discrepancies/${discrepancy.id}`)
				.send({ status: 'DONE' });
			expect(badStatus.status).toBe(400);
		});

		it('answers 404 for unknown reports and discrepancies and 403 for merchant users', async () => {
			const missingReport = newId('reconciliationReport');
			expect((await asUser(superAdmin).get(`/core/reconciliation/reports/${missingReport}`)).status).toBe(404);
			expect((await asUser(superAdmin).get(`/core/reconciliation/reports/${missingReport}/discrepancies`)).status).toBe(
				404
			);
			const patch = await asUser(superAdmin)
				.patch(`/core/reconciliation/discrepancies/${newId('reconciliationDiscrepancy')}`)
				.send({ status: 'IGNORED' });
			expect(patch.status).toBe(404);
			expect(patch.body.error.details).toMatchObject({ resource: 'Discrepancy' });

			expect((await asUser(team.user).get('/core/reconciliation/reports')).status).toBe(403);
			expect((await asUser(team.user2).get('/core/reconciliation/discrepancies')).status).toBe(403);
			expect((await asUser(admin).get('/core/reconciliation/reports')).status).toBe(200);
			expect((await asUser(admin).patch(`/core/reconciliation/discrepancies/${missingReport}`).send({})).status).toBe(
				403
			);
		});
	});

	describe('POST /core/reconciliation/inject-discrepancy', () => {
		it('changes only the gateway side and records what it did', async () => {
			const { payment, row } = await capturedPayment(team.merchant._id);

			const res = await asUser(superAdmin)
				.post('/core/reconciliation/inject-discrepancy')
				.send({ type: 'AMOUNT_MISMATCH', paymentId: payment._id, delta: 250 });

			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				id: row._id,
				amount: 499750,
				amountCaptured: 499750,
				anomaly: 'AMOUNT_MISMATCH',
			});
			const activity = await ActivityLog.findOne({ action: 'discrepancy.injected' }).lean();
			expect(activity.metadata).toMatchObject({ type: 'AMOUNT_MISMATCH', original: { amount: 500000, fee: 10000 } });
		});

		it('refuses payments that cannot carry a discrepancy', async () => {
			const inject = (body) => asUser(superAdmin).post('/core/reconciliation/inject-discrepancy').send(body);
			const authorized = await createPayment(team.merchant._id, { status: 'AUTHORIZED' });
			expect((await inject({ type: 'FEE_MISMATCH', paymentId: authorized._id })).status).toBe(422);

			const noRow = await createPayment(team.merchant._id);
			const missingRow = await inject({ type: 'FEE_MISMATCH', paymentId: noRow._id });
			expect(missingRow.status).toBe(404);
			expect(missingRow.body.error.details).toMatchObject({ resource: 'GatewayTransaction' });

			expect((await inject({ type: 'FEE_MISMATCH', paymentId: newId('payment') })).status).toBe(404);
			expect((await inject({ type: 'FEE_MISMATCH' })).status).toBe(400);
			expect((await inject({ type: 'MISSING_INTERNAL', paymentId: noRow._id })).status).toBe(422);
			const { payment } = await capturedPayment(team.merchant._id, { amount: 1000, fee: 20 });
			expect((await inject({ type: 'AMOUNT_MISMATCH', paymentId: payment._id, delta: 1000 })).status).toBe(422);
			expect(
				(await asUser(team.user).post('/core/reconciliation/inject-discrepancy').send({ type: 'MISSING_INTERNAL' }))
					.status
			).toBe(403);
		});

		it('does not exist in production', async () => {
			jest.replaceProperty(config, 'isProd', true);
			const res = await asUser(superAdmin)
				.post('/core/reconciliation/inject-discrepancy')
				.send({ type: 'MISSING_INTERNAL' });
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
			expect(await GatewayTransaction.countDocuments()).toBe(0);
		});
	});
});
