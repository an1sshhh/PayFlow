const { reconcileGateway } = require('./engine.js');
const ApiError = require('../../core/ApiError.js');
const { findGatewayByCode, listGateways } = require('../../database/dbo/gatewayDBO.js');
const { withTransaction } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const Payment = require('../../database/models/payment.js');
const ReconciliationDiscrepancy = require('../../database/models/reconciliationDiscrepancy.js');
const ReconciliationReport = require('../../database/models/reconciliationReport.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { logType } = require('../../shared/loggers/types.js');
const { queue, RetryJobLater } = require('../../shared/queue/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { newId, randomString } = require('../../shared/utils/ids.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { calcFee } = require('../../shared/utils/money.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { ok, created, page, fail, unwrap } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { JobNames } = require('../../types/jobNames.js');
const { DEFAULT_CURRENCY, PaymentMethod } = require('../../types/paymentMethods.js');
const { CapturedPaymentStatuses } = require('../../types/paymentStatus.js');
const {
	DiscrepancySeverity,
	DiscrepancyStatus,
	DiscrepancyType,
	ReconReportStatus,
	SimulatorAnomalyType,
} = require('../../types/reconciliation.js');
const { StepStatus } = require('../../types/stepStatus.js');
const ledgerService = require('../ledger/service.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { listUsableMerchants, resolveMerchantClient } = require('../payment/gateways/merchantClients.js');

/**
 * Reconciliation (docs/CONTRACT.md sections 12.6, 13.13).
 *
 *  - POST /run inserts a QUEUED report and enqueues `reconciliation.run` in one transaction (202).
 *  - The job holds `lockKey.reconciliation(code)` for EVERY gateway of the report while it runs, so
 *    two runs touching the same gateway can never overlap; a run that finds a lock taken is
 *    retried later (and marked FAILED when it runs out of attempts).
 *  - Discrepancies are per report: a re-run of a period creates a new report.
 */

const DEFAULT_PERIOD_MS = 24 * 60 * 60 * 1000;
const MAX_PERIOD_MS = 31 * DEFAULT_PERIOD_MS;
const START_LOCK_TTL_MS = 10000;
const START_LOCK_WAIT_MS = 2000;
const RUN_LOCK_TTL_MS = 60000;
const RUN_LOCK_BUSY_RETRY_MS = 5000;
const RUN_MAX_ATTEMPTS = 3;
const DEFAULT_INJECTED_AMOUNT_DELTA = 100;
const DEFAULT_INJECTED_FEE_DELTA = 50;
const DEFAULT_MISSING_INTERNAL_AMOUNT = 100000;
const ACTIVE_REPORT_STATUSES = [ReconReportStatus.QUEUED, ReconReportStatus.RUNNING];
const REPORT_SORT_FIELDS = ['createdAt'];
const DISCREPANCY_SORT_FIELDS = ['createdAt', 'differenceAmount'];

/**
 * Runs `fn` while holding the reconciliation lock of every gateway (taken in code order, so two
 * callers can never wait on each other in a cycle).
 */
function withGatewayLocks(gatewayCodes, fn, options) {
	const keys = [...new Set(gatewayCodes)].sort().map((code) => lockKey.reconciliation(code));
	const run = keys.reduceRight(
		(inner, key) => () => lockManager.withLock(key, inner, options),
		() => fn()
	);
	return run();
}

const isLockBusy = (error) => ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED;

function inProgress(gatewayCodes) {
	return fail(
		HttpStatus.CONFLICT,
		'A reconciliation run for one of these gateways is already queued or running',
		ErrorCodes.RECONCILIATION_IN_PROGRESS,
		{ gatewayCodes }
	);
}

function validationFailure(message, path) {
	return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, { issues: [{ path, message }] });
}

/* ------------------------------------------------------------------ sync */

/**
 * Pulls the acquirers' own records of a period into gateway_transactions (client.syncTransactions;
 * Razorpay: GET /payments and GET /refunds), so that reconciliation compares PayFlow's books with
 * what the ACQUIRER says - including fees and taxes it reported after the capture. One gateway that
 * cannot be read never stops the others.
 *
 * @param {string[]} gatewayCodes
 * @param {Date} periodStart
 * @param {Date} periodEnd
 * @param {string} requestId
 * @returns {Promise<{ gatewayCode: string, status: 'SYNCED'|'SKIPPED'|'FAILED', payments?: number,
 *           refunds?: number, requests?: number, reason?: string,
 *           merchants?: { merchantId: string, status: string, payments?: number, refunds?: number,
 *           requests?: number, reason?: string }[] }[]>} `merchants`: per merchant account, for a
 *          gateway whose merchants bring their own credentials (Razorpay)
 */
async function syncCodes(gatewayCodes, periodStart, periodEnd, requestId) {
	const results = [];
	for (const gatewayCode of gatewayCodes) {
		if (!GatewayFactory.has(gatewayCode)) {
			results.push({ gatewayCode, status: 'SKIPPED', reason: 'no client registered' });
			continue;
		}
		const client = GatewayFactory.getClient(gatewayCode);
		if (client.usesMerchantCredentials) {
			results.push(await syncPerMerchant(gatewayCode, periodStart, periodEnd, requestId));
			continue;
		}
		if (!client.isConfigured()) {
			results.push({
				gatewayCode,
				status: 'SKIPPED',
				reason: client.configurationStatus()?.status ?? 'not configured',
			});
			continue;
		}
		results.push({ gatewayCode, ...(await syncOne(client, gatewayCode, periodStart, periodEnd, requestId)) });
	}
	return results;
}

/** @private one client's syncTransactions as `{ status, payments?, refunds?, requests?, reason? }` */
async function syncOne(client, gatewayCode, periodStart, periodEnd, requestId, merchantId) {
	try {
		const summary = await client.syncTransactions(requestId, { from: periodStart, to: periodEnd });
		if (summary === null || summary === undefined) {
			return { status: 'SKIPPED', reason: 'the client does not support transaction sync' };
		}
		return { status: 'SYNCED', ...summary };
	} catch (error) {
		const reason = String(error?.message ?? error).slice(0, 300);
		extraLogger(
			requestId,
			{ gatewayCode, merchantId: merchantId ?? undefined },
			{ message: 'transaction sync failed', reason },
			StepStatus.RECONCILIATION_FAILED,
			logType.warn
		);
		return { status: 'FAILED', reason };
	}
}

/**
 * @private A gateway whose merchants bring their own accounts: every merchant with ACTIVE, verified
 * credentials is synced with ITS client (the records are tagged with that merchant), one after the
 * other; one that fails never stops the others. The gateway's result adds up the merchants':
 * SYNCED when none failed, FAILED when one did, SKIPPED when there was no merchant to sync.
 */
async function syncPerMerchant(gatewayCode, periodStart, periodEnd, requestId) {
	const merchantIds = await listUsableMerchants(gatewayCode);
	if (merchantIds.length === 0) return { gatewayCode, status: 'SKIPPED', reason: 'no merchant credentials' };

	const merchants = [];
	for (const merchantId of merchantIds) {
		const resolved = await resolveMerchantClient(gatewayCode, merchantId);
		if (!resolved.ok) {
			merchants.push({ merchantId, status: 'SKIPPED', reason: resolved.reason });
			continue;
		}
		merchants.push({
			merchantId,
			...(await syncOne(resolved.client, gatewayCode, periodStart, periodEnd, requestId, merchantId)),
		});
	}
	const synced = merchants.filter((merchant) => merchant.status === 'SYNCED');
	const failed = merchants.filter((merchant) => merchant.status === 'FAILED');
	const total = (key) => synced.reduce((sum, merchant) => sum + (merchant[key] ?? 0), 0);
	const result = { gatewayCode, payments: total('payments'), refunds: total('refunds'), requests: total('requests') };
	if (failed.length > 0) {
		return {
			...result,
			status: 'FAILED',
			reason: `${failed.length} of ${merchants.length} merchant account(s) could not be read`,
			merchants,
		};
	}
	if (synced.length === 0) {
		return { ...result, status: 'SKIPPED', reason: merchants[0]?.reason ?? 'no merchant credentials', merchants };
	}
	return { ...result, status: 'SYNCED', merchants };
}

/**
 * POST /core/reconciliation/sync (and the recurring `reconciliation.sync_transactions` job):
 * refreshes gateway_transactions from the acquirers for a period, before a reconciliation run.
 *
 * @param {{ gatewayCodes?: string[], periodStart?: Date, periodEnd?: Date }} input defaults: every
 *        gateway, the 24 hours before periodEnd, periodEnd = now
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> { periodStart, periodEnd, results }; 404 GATEWAY_NOT_FOUND,
 *          400 VALIDATION_ERROR
 */
async function syncGatewayTransactions(input = {}, ctx) {
	const known = (await Gateway.distinct('code')).sort();
	const gatewayCodes = input.gatewayCodes?.length > 0 ? [...new Set(input.gatewayCodes)].sort() : known;
	const unknown = gatewayCodes.filter((code) => !known.includes(code));
	if (unknown.length > 0) {
		return fail(HttpStatus.NOT_FOUND, `Gateway ${unknown.join(', ')} not found`, ErrorCodes.GATEWAY_NOT_FOUND, {
			gatewayCodes: unknown,
		});
	}
	const periodEnd = input.periodEnd ?? new Date();
	const periodStart = input.periodStart ?? new Date(periodEnd.getTime() - DEFAULT_PERIOD_MS);
	if (periodStart.getTime() >= periodEnd.getTime()) {
		return validationFailure('periodStart must be before periodEnd', 'periodStart');
	}
	if (periodEnd.getTime() - periodStart.getTime() > MAX_PERIOD_MS) {
		return validationFailure('the period may cover at most 31 days', 'periodEnd');
	}

	const results = await syncCodes(gatewayCodes, periodStart, periodEnd, ctx?.requestId ?? '');
	if (ctx?.actor?.type === 'user') {
		await recordActivity({
			ctx,
			action: ActivityActions.GATEWAY_TRANSACTIONS_SYNCED,
			resourceType: ActivityResourceTypes.GATEWAY,
			resourceId: null,
			merchantId: null,
			description: `Gateway transactions of ${gatewayCodes.join(', ') || 'no gateway'} synchronized`,
			metadata: { periodStart, periodEnd, results },
		});
	}
	const failed = results.filter((result) => result.status === 'FAILED').length;
	return ok(
		{ periodStart, periodEnd, results },
		failed > 0 ? `Gateway transactions synchronized with ${failed} failure(s)` : 'Gateway transactions synchronized'
	);
}

/* ------------------------------------------------------------------ run */

/**
 * POST /core/reconciliation/run: queues a reconciliation of the given gateways and period.
 *
 * @param {{ gatewayCodes?: string[], periodStart?: Date, periodEnd?: Date }} input defaults: every
 *        gateway, the 24 hours before periodEnd, periodEnd = now
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 202 -> ReconciliationReport (QUEUED); 404 GATEWAY_NOT_FOUND,
 *          409 RECONCILIATION_IN_PROGRESS, 400 VALIDATION_ERROR
 */
async function startRun(input = {}, ctx) {
	const known = (await Gateway.distinct('code')).sort();
	const gatewayCodes = input.gatewayCodes?.length > 0 ? [...new Set(input.gatewayCodes)].sort() : known;
	const unknown = gatewayCodes.filter((code) => !known.includes(code));
	if (unknown.length > 0) {
		return fail(HttpStatus.NOT_FOUND, `Gateway ${unknown.join(', ')} not found`, ErrorCodes.GATEWAY_NOT_FOUND, {
			gatewayCodes: unknown,
		});
	}
	if (gatewayCodes.length === 0) {
		return fail(HttpStatus.NOT_FOUND, 'No gateway is configured', ErrorCodes.GATEWAY_NOT_FOUND, { gatewayCodes });
	}

	const periodEnd = input.periodEnd ?? new Date();
	const periodStart = input.periodStart ?? new Date(periodEnd.getTime() - DEFAULT_PERIOD_MS);
	if (periodStart.getTime() >= periodEnd.getTime()) {
		return validationFailure('periodStart must be before periodEnd', 'periodStart');
	}
	if (periodEnd.getTime() - periodStart.getTime() > MAX_PERIOD_MS) {
		return validationFailure('the period may cover at most 31 days', 'periodEnd');
	}

	let report;
	try {
		// The locks make "is a run in progress?" and "queue this run" one step for every gateway.
		report = await withGatewayLocks(
			gatewayCodes,
			async () => {
				const active = await ReconciliationReport.exists({
					status: { $in: ACTIVE_REPORT_STATUSES },
					gatewayCodes: { $in: gatewayCodes },
				});
				if (active) return null;
				return withTransaction(async (session) => {
					const reportId = newId('reconciliationReport');
					const { jobId } = await queue.enqueue(
						JobNames.RECONCILIATION_RUN,
						{ reportId },
						{ dedupeKey: `${JobNames.RECONCILIATION_RUN}:${reportId}`, maxAttempts: RUN_MAX_ATTEMPTS, session }
					);
					const [doc] = await ReconciliationReport.create(
						[
							{
								_id: reportId,
								gatewayCodes,
								periodStart,
								periodEnd,
								status: ReconReportStatus.QUEUED,
								syncFirst: input.syncFirst !== false,
								triggeredBy: ctx?.actor?.id ?? null,
								jobId,
							},
						],
						{ session }
					);
					await recordActivity({
						ctx,
						action: ActivityActions.RECONCILIATION_STARTED,
						resourceType: ActivityResourceTypes.RECONCILIATION_REPORT,
						resourceId: reportId,
						merchantId: null,
						description: `Reconciliation of ${gatewayCodes.join(', ')} queued`,
						metadata: { gatewayCodes, periodStart, periodEnd },
						session,
					});
					return doc.toObject();
				});
			},
			{ ttlMs: START_LOCK_TTL_MS, waitMs: START_LOCK_WAIT_MS }
		);
	} catch (error) {
		if (isLockBusy(error)) return inProgress(gatewayCodes);
		throw error;
	}
	if (!report) return inProgress(gatewayCodes);

	extraLogger(
		ctx?.requestId,
		{ status: report.status },
		{ reportId: report._id, gatewayCodes, periodStart, periodEnd, jobId: report.jobId },
		StepStatus.RECONCILIATION_STARTED
	);
	return ok(report, 'Reconciliation queued', HttpStatus.ACCEPTED);
}

/** Adds one gateway's figures to the report summary (section 7.4). */
function buildSummary(results, ledgerCheck) {
	const byType = Object.fromEntries(Object.values(DiscrepancyType).map((type) => [type, 0]));
	const bySeverity = Object.fromEntries(Object.values(DiscrepancySeverity).map((severity) => [severity, 0]));
	const totals = { gatewayTransactions: 0, internalRecords: 0, matched: 0, discrepancies: 0, discrepancyAmount: 0 };
	const byGateway = [];
	for (const { discrepancies, stats } of results) {
		for (const item of discrepancies) {
			byType[item.type] += 1;
			bySeverity[item.severity] += 1;
			totals.discrepancyAmount += Math.abs(item.differenceAmount);
		}
		totals.gatewayTransactions += stats.gatewayTransactions;
		totals.internalRecords += stats.internalRecords;
		totals.matched += stats.matched;
		totals.discrepancies += stats.discrepancies;
		byGateway.push(stats);
	}
	return {
		totals,
		byType,
		bySeverity,
		byGateway,
		ledger: {
			balanced: ledgerCheck.balanced,
			totalDebits: ledgerCheck.totalDebits,
			totalCredits: ledgerCheck.totalCredits,
		},
	};
}

async function markFailed(reportId, message, requestId) {
	await ReconciliationReport.updateOne(
		{ _id: reportId, status: { $in: ACTIVE_REPORT_STATUSES } },
		{ $set: { status: ReconReportStatus.FAILED, error: message, completedAt: new Date() } }
	);
	extraLogger(
		requestId,
		{ status: ReconReportStatus.FAILED },
		{ reportId, error: message },
		StepStatus.RECONCILIATION_FAILED,
		logType.error
	);
}

/** The comparison itself, run while every gateway lock is held. */
async function executeReport(reportId) {
	const report = await ReconciliationReport.findOneAndUpdate(
		{ _id: reportId, status: { $in: ACTIVE_REPORT_STATUSES } },
		{ $set: { status: ReconReportStatus.RUNNING, startedAt: new Date(), error: null } },
		{ returnDocument: 'after' }
	).lean();
	if (!report) return null;

	// The external side comes from the acquirers: refresh it first (unless the run says not to).
	const sync =
		report.syncFirst === false
			? null
			: await syncCodes(report.gatewayCodes, report.periodStart, report.periodEnd, report.jobId ?? '');

	const results = [];
	for (const gatewayCode of report.gatewayCodes) {
		results.push(await reconcileGateway(gatewayCode, report.periodStart, report.periodEnd));
	}
	const ledgerCheck = unwrap(await ledgerService.verifyBalances({}));
	const summary = { ...buildSummary(results, ledgerCheck), sync };
	const discrepancies = results.flatMap((result) =>
		result.discrepancies.map((item) => ({ _id: newId('reconciliationDiscrepancy'), ...item, reportId }))
	);

	// A re-run after a crash replaces what the interrupted run may have stored.
	return withTransaction(async (session) => {
		await ReconciliationDiscrepancy.deleteMany({ reportId }, { session });
		if (discrepancies.length > 0) await ReconciliationDiscrepancy.insertMany(discrepancies, { session });
		return ReconciliationReport.findOneAndUpdate(
			{ _id: reportId, status: ReconReportStatus.RUNNING },
			{ $set: { status: ReconReportStatus.COMPLETED, summary, completedAt: new Date(), error: null } },
			{ returnDocument: 'after', session }
		).lean();
	});
}

/**
 * Body of the `reconciliation.run` job: runs the comparison of a queued report.
 * Idempotent: a report that is COMPLETED / FAILED (or missing) is left alone.
 *
 * @param {string} reportId
 * @param {{ jobId?: string, isLastAttempt?: boolean }} [job] the job context
 * @returns {Promise<object>} 200 -> { reportId, status, discrepancies }
 * @throws {RetryJobLater} when another run holds the lock of one of the gateways
 */
async function runReport(reportId, job = {}) {
	const requestId = job.jobId ?? '';
	const existing = await ReconciliationReport.findById(reportId).lean();
	if (!existing || !ACTIVE_REPORT_STATUSES.includes(existing.status)) {
		return ok({ reportId, status: existing?.status ?? null, skipped: true }, 'Nothing to run');
	}

	let report;
	try {
		report = await withGatewayLocks(existing.gatewayCodes, () => executeReport(reportId), {
			ttlMs: RUN_LOCK_TTL_MS,
			waitMs: 0,
		});
	} catch (error) {
		if (isLockBusy(error)) {
			if (job.isLastAttempt) {
				await markFailed(reportId, 'Another reconciliation run kept the gateway locked', requestId);
				return ok({ reportId, status: ReconReportStatus.FAILED }, 'Reconciliation failed');
			}
			throw new RetryJobLater(RUN_LOCK_BUSY_RETRY_MS, 'reconciliation lock is held by another run');
		}
		if (job.isLastAttempt !== false) {
			await markFailed(reportId, error?.message ?? 'Reconciliation failed', requestId);
		}
		throw error;
	}
	if (!report) return ok({ reportId, skipped: true }, 'Nothing to run');

	extraLogger(
		requestId,
		{ status: report.status },
		{ reportId, gatewayCodes: report.gatewayCodes, totals: report.summary.totals, byType: report.summary.byType },
		StepStatus.RECONCILIATION_COMPLETED
	);
	return ok(
		{ reportId, status: report.status, discrepancies: report.summary.totals.discrepancies },
		'Reconciliation completed'
	);
}

/* ------------------------------------------------------------------ reports and discrepancies */

function invalidSort(allowed) {
	return validationFailure(`sort must be one of: ${allowed.join(', ')}`, 'sort');
}

function notFound(resource, id) {
	return fail(
		HttpStatus.NOT_FOUND,
		`${resource === 'ReconciliationReport' ? 'Reconciliation report' : 'Discrepancy'} not found`,
		ErrorCodes.NOT_FOUND,
		{
			resource,
			id,
		}
	);
}

/**
 * GET /core/reconciliation/reports
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, status?: string[],
 *           gatewayCode?: string }} query
 * @returns {Promise<object>} page of ReconciliationReport
 */
async function listReports(query = {}) {
	const { page: currentPage, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, REPORT_SORT_FIELDS, '-createdAt');
	if (!sort) return invalidSort(REPORT_SORT_FIELDS);
	const filter = { ...dateRangeFilter(query.from, query.to) };
	if (query.status?.length > 0) filter.status = { $in: query.status };
	if (query.gatewayCode) filter.gatewayCodes = query.gatewayCode;
	const { items, pagination } = await paginate(ReconciliationReport, filter, { page: currentPage, limit, sort });
	return page(items, pagination);
}

/**
 * GET /core/reconciliation/reports/:reportId
 * @param {string} reportId
 * @returns {Promise<object>} ReconciliationReport or 404 NOT_FOUND
 */
async function getReport(reportId) {
	const report = await ReconciliationReport.findById(reportId).lean();
	if (!report) return notFound('ReconciliationReport', reportId);
	return ok(report);
}

function discrepancyFilter(query) {
	const filter = { ...dateRangeFilter(query.from, query.to) };
	if (query.reportId) filter.reportId = query.reportId;
	if (query.type?.length > 0) filter.type = { $in: query.type };
	if (query.severity?.length > 0) filter.severity = { $in: query.severity };
	if (query.status?.length > 0) filter.status = { $in: query.status };
	if (query.gatewayCode) filter.gatewayCode = query.gatewayCode;
	if (query.paymentId) filter.paymentId = query.paymentId;
	return filter;
}

/**
 * GET /core/reconciliation/discrepancies and /reports/:reportId/discrepancies
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, reportId?: string,
 *           paymentId?: string, type?: string[], severity?: string[], status?: string[], gatewayCode?: string }} query
 * @returns {Promise<object>} page of Discrepancy; 404 NOT_FOUND when `reportId` names no report
 */
async function listDiscrepancies(query = {}) {
	if (query.reportId && !(await ReconciliationReport.exists({ _id: query.reportId }))) {
		return notFound('ReconciliationReport', query.reportId);
	}
	const { page: currentPage, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, DISCREPANCY_SORT_FIELDS, '-createdAt');
	if (!sort) return invalidSort(DISCREPANCY_SORT_FIELDS);
	const { items, pagination } = await paginate(ReconciliationDiscrepancy, discrepancyFilter(query), {
		page: currentPage,
		limit,
		sort,
	});
	return page(items, pagination);
}

/**
 * PATCH /core/reconciliation/discrepancies/:discrepancyId: resolve, ignore or reopen.
 * @param {string} discrepancyId
 * @param {{ status: string, resolutionNote?: string|null }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} Discrepancy or 404 NOT_FOUND
 */
async function updateDiscrepancy(discrepancyId, input, ctx) {
	const before = await ReconciliationDiscrepancy.findById(discrepancyId).lean();
	if (!before) return notFound('Discrepancy', discrepancyId);

	const closing = input.status !== DiscrepancyStatus.OPEN;
	const note = input.resolutionNote === undefined ? before.resolutionNote : input.resolutionNote || null;
	const set = {
		status: input.status,
		resolutionNote: note,
		resolvedBy: closing ? (ctx?.actor?.id ?? null) : null,
		resolvedAt: closing ? new Date() : null,
	};
	const updated = await withTransaction(async (session) => {
		const doc = await ReconciliationDiscrepancy.findOneAndUpdate(
			{ _id: discrepancyId },
			{ $set: set },
			{ returnDocument: 'after', session }
		).lean();
		await recordActivity({
			ctx,
			action: ActivityActions.DISCREPANCY_UPDATED,
			resourceType: ActivityResourceTypes.DISCREPANCY,
			resourceId: discrepancyId,
			merchantId: before.merchantId ?? null,
			description: `Discrepancy ${discrepancyId} (${before.type}) marked ${input.status}`,
			changes: {
				before: { status: before.status, resolutionNote: before.resolutionNote },
				after: { status: doc.status, resolutionNote: doc.resolutionNote },
			},
			session,
		});
		return doc;
	});
	return ok(updated, `Discrepancy marked ${input.status}`);
}

/* ------------------------------------------------------------------ dev-only injection */

function unprocessable(message, details) {
	return fail(HttpStatus.UNPROCESSABLE_ENTITY, message, ErrorCodes.UNPROCESSABLE, details);
}

function gatewayRefFor(gatewayCode, existingRef) {
	// Same shape as the gateway's own references (order_..., pay_...); an injected one otherwise.
	const prefix = existingRef?.includes('_') ? existingRef.split('_')[0] : `${gatewayCode}_injected`;
	return `${prefix}_${randomString(18)}`;
}

/** The gateway row a payment was captured with (its winning attempt). */
async function findWinningRow(payment) {
	if (!payment.gatewayCode || !payment.gatewayRef) return null;
	return GatewayTransaction.findOne({
		gatewayCode: payment.gatewayCode,
		gatewayRef: payment.gatewayRef,
		kind: GatewayTxnKind.PAYMENT,
	})
		.sort({ createdAt: 1 })
		.lean();
}

/** MISSING_INTERNAL: a CAPTURED gateway row for a payment PayFlow never created. */
async function injectMissingInternal(input, ctx, session) {
	const gateway = input.gatewayCode
		? await findGatewayByCode(input.gatewayCode, { session })
		: (await listGateways({ enabledOnly: true }))[0];
	if (!gateway)
		return {
			failure: fail(HttpStatus.NOT_FOUND, 'Gateway not found', ErrorCodes.GATEWAY_NOT_FOUND, {
				gatewayCode: input.gatewayCode ?? null,
			}),
		};

	const amount = input.delta ?? DEFAULT_MISSING_INTERNAL_AMOUNT;
	const now = new Date();
	const [row] = await GatewayTransaction.create(
		[
			{
				gatewayCode: gateway.code,
				kind: GatewayTxnKind.PAYMENT,
				gatewayRef: gatewayRefFor(gateway.code),
				paymentId: input.paymentId ?? newId('payment'),
				attemptId: null,
				merchantId: ctx?.merchantId ?? null,
				method: PaymentMethod.CARD,
				currency: gateway.supportedCurrencies?.[0] ?? DEFAULT_CURRENCY,
				amount,
				amountCaptured: amount,
				fee: calcFee(amount, gateway.fees?.card ?? { percentBps: 0, fixed: 0 }),
				status: GatewayTxnStatus.CAPTURED,
				authorizedAt: now,
				capturedAt: now,
				anomaly: SimulatorAnomalyType.MISSING_INTERNAL,
			},
		],
		{ session }
	);
	return { row: row.toObject(), original: null };
}

/** Applies one anomaly to the winning gateway row of a captured payment. */
async function injectOnRow(type, row, delta, session) {
	const original = { amount: row.amountCaptured, fee: row.fee, status: row.status };
	switch (type) {
		case SimulatorAnomalyType.AMOUNT_MISMATCH: {
			const change = delta ?? DEFAULT_INJECTED_AMOUNT_DELTA;
			if (change >= row.amountCaptured) {
				return {
					failure: unprocessable('delta must be smaller than the captured amount', {
						amountCaptured: row.amountCaptured,
					}),
				};
			}
			const updated = await GatewayTransaction.findOneAndUpdate(
				{ _id: row._id },
				{ $inc: { amount: -change, amountCaptured: -change }, $set: { anomaly: type } },
				{ returnDocument: 'after', session }
			).lean();
			return { row: updated, original };
		}
		case SimulatorAnomalyType.FEE_MISMATCH: {
			const updated = await GatewayTransaction.findOneAndUpdate(
				{ _id: row._id },
				{ $inc: { fee: delta ?? DEFAULT_INJECTED_FEE_DELTA }, $set: { anomaly: type } },
				{ returnDocument: 'after', session }
			).lean();
			return { row: updated, original };
		}
		case SimulatorAnomalyType.STATUS_MISMATCH: {
			const updated = await GatewayTransaction.findOneAndUpdate(
				{ _id: row._id },
				{ $set: { status: GatewayTxnStatus.FAILED, failedAt: new Date(), anomaly: type } },
				{ returnDocument: 'after', session }
			).lean();
			return { row: updated, original };
		}
		case SimulatorAnomalyType.DUPLICATE: {
			const copy = { ...row };
			delete copy._id;
			delete copy.createdAt;
			delete copy.updatedAt;
			const [duplicate] = await GatewayTransaction.create(
				[
					{
						...copy,
						gatewayRef: gatewayRefFor(row.gatewayCode, row.gatewayRef),
						attemptId: null,
						settlementId: null,
						settledAt: null,
						anomaly: type,
					},
				],
				{ session }
			);
			return { row: duplicate.toObject(), original };
		}
		case SimulatorAnomalyType.MISSING_GATEWAY: {
			await GatewayTransaction.deleteOne({ _id: row._id }, { session });
			return { row: { ...row, anomaly: type }, original };
		}
		default:
			return { failure: unprocessable(`Unsupported anomaly type ${type}`, { type }) };
	}
}

/**
 * POST /core/reconciliation/inject-discrepancy (development only): changes the GATEWAY's side of
 * a captured payment on purpose so that the next reconciliation run has something to find. Edits
 * `gateway_transactions` only (and records an activity entry); PayFlow's own books are untouched.
 *
 * @param {{ type: string, paymentId?: string, delta?: number, gatewayCode?: string }} input
 *        gatewayCode: MISSING_INTERNAL only, default the first enabled gateway
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 201 -> GatewayTransaction (the changed, inserted or deleted row);
 *          404 NOT_FOUND (payment or its gateway transaction), 422 UNPROCESSABLE
 */
async function injectDiscrepancy(input, ctx) {
	let payment = null;
	if (input.paymentId) payment = await Payment.findById(input.paymentId).lean();

	if (input.type === SimulatorAnomalyType.MISSING_INTERNAL) {
		if (payment)
			return unprocessable('MISSING_INTERNAL needs a payment id that does not exist', { paymentId: input.paymentId });
	} else {
		if (!payment) {
			return fail(HttpStatus.NOT_FOUND, 'Payment not found', ErrorCodes.NOT_FOUND, {
				resource: 'Payment',
				id: input.paymentId,
			});
		}
		if (!CapturedPaymentStatuses.includes(payment.status)) {
			return unprocessable('Only a captured payment can be given a discrepancy', { status: payment.status });
		}
	}

	const result = await withTransaction(async (session) => {
		let outcome;
		if (input.type === SimulatorAnomalyType.MISSING_INTERNAL) {
			outcome = await injectMissingInternal(input, ctx, session);
		} else {
			const row = await findWinningRow(payment);
			if (!row) {
				return {
					failure: fail(HttpStatus.NOT_FOUND, 'The payment has no gateway transaction', ErrorCodes.NOT_FOUND, {
						resource: 'GatewayTransaction',
						id: payment._id,
					}),
				};
			}
			outcome = await injectOnRow(input.type, row, input.delta, session);
		}
		if (outcome.failure) return outcome;

		await recordActivity({
			ctx,
			action: ActivityActions.DISCREPANCY_INJECTED,
			resourceType: ActivityResourceTypes.PAYMENT,
			resourceId: outcome.row.paymentId,
			merchantId: outcome.row.merchantId ?? null,
			description: `Injected ${input.type} on gateway transaction ${outcome.row._id}`,
			metadata: {
				type: input.type,
				gatewayTransactionId: outcome.row._id,
				delta: input.delta ?? null,
				original: outcome.original,
			},
			session,
		});
		return outcome;
	});
	if (result.failure) return result.failure;
	return created(result.row, `${input.type} injected`);
}

Object.assign(module.exports, {
	startRun,
	syncGatewayTransactions,
	runReport,
	listReports,
	getReport,
	listDiscrepancies,
	updateDiscrepancy,
	injectDiscrepancy,
});
