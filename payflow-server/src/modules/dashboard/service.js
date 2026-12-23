const { listGateways } = require('../../database/dbo/gatewayDBO.js');
const Gateway = require('../../database/models/gateway.js');
const LedgerAccount = require('../../database/models/ledgerAccount.js');
const Payment = require('../../database/models/payment.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const ReconciliationDiscrepancy = require('../../database/models/reconciliationDiscrepancy.js');
const Refund = require('../../database/models/refund.js');
const WebhookDelivery = require('../../database/models/webhookDelivery.js');
const { queue } = require('../../shared/queue/index.js');
const { ok, fail, unwrap } = require('../../shared/utils/serviceResult.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { AttemptStatus, CircuitState, HealthStatus } = require('../../types/gatewayOutcome.js');
const { LedgerAccountKind } = require('../../types/ledgerAccounts.js');
const { DEFAULT_CURRENCY } = require('../../types/paymentMethods.js');
const { CapturedPaymentStatuses, PaymentStatus } = require('../../types/paymentStatus.js');
const { DiscrepancyStatus } = require('../../types/reconciliation.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const { WebhookDeliveryStatus } = require('../../types/webhookTypes.js');
const ledgerService = require('../ledger/service.js');

/**
 * Dashboard analytics (docs/CONTRACT.md section 13.14). Every figure is computed by an
 * aggregation pipeline whose $match starts with the leading fields of an existing index:
 *   payments   { merchantId, createdAt } (scoped) / { createdAt } (platform-wide)
 *   refunds    { merchantId, createdAt } / { createdAt }
 *   attempts   { gatewayCode, createdAt }
 * A merchant user always sees their own merchant; an admin sees one merchant (X-Merchant-Id) or
 * the whole platform. Amounts are integer minor units; rates are ratios with 4 decimals.
 */

const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_BUCKETS = 2208; // 92 days of hours
const INTERVAL_MS = Object.freeze({ hour: 60 * 60 * 1000, day: 24 * 60 * 60 * 1000 });

const SUCCESSFUL_STATUSES = [...CapturedPaymentStatuses, PaymentStatus.AUTHORIZED];
const IN_FLIGHT_STATUSES = [PaymentStatus.CREATED, PaymentStatus.PENDING];

/** Ratio with 4 decimals; 0 when the denominator is 0. */
const ratio = (numerator, denominator) => (denominator > 0 ? Math.round((numerator / denominator) * 10000) / 10000 : 0);

/** successRate = captured-or-authorized / (total - still in flight). */
const successRateOf = (row) => ratio(row.captured + row.authorized, row.payments - row.pending);

/** `{ $sum: 1 }` restricted to documents whose `field` is one of `values`. */
const countIn = (field, values) => ({ $sum: { $cond: [{ $in: [field, values] }, 1, 0] } });
const sumIn = (field, values, amountField) => ({ $sum: { $cond: [{ $in: [field, values] }, amountField, 0] } });

/** Counters shared by every payment breakdown. */
const paymentCounters = Object.freeze({
	payments: { $sum: 1 },
	captured: countIn('$status', CapturedPaymentStatuses),
	authorized: countIn('$status', [PaymentStatus.AUTHORIZED]),
	pending: countIn('$status', IN_FLIGHT_STATUSES),
	failed: countIn('$status', [PaymentStatus.FAILED]),
	cancelled: countIn('$status', [PaymentStatus.CANCELLED]),
	capturedAmount: sumIn('$status', CapturedPaymentStatuses, '$amountCaptured'),
});

const EMPTY_COUNTERS = Object.freeze({
	payments: 0,
	captured: 0,
	authorized: 0,
	pending: 0,
	failed: 0,
	cancelled: 0,
	capturedAmount: 0,
});

/** The window of a query: [from, to), default the last 24 hours. */
function resolveWindow(query = {}) {
	const to = query.to ?? new Date();
	const from = query.from ?? new Date(to.getTime() - DEFAULT_WINDOW_MS);
	return { from, to };
}

function invalidWindow(message) {
	return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, { issues: [{ path: 'from', message }] });
}

/** $match of a merchant-scoped collection with `createdAt` and `currency`. */
function scopedMatch(ctx, window, currency) {
	return {
		...(ctx?.merchantId ? { merchantId: ctx.merchantId } : {}),
		createdAt: { $gte: window.from, $lt: window.to },
		currency,
	};
}

/** Validates the window and returns the common inputs of every endpoint, or a failure. */
function prepare(query) {
	const window = resolveWindow(query);
	if (window.from.getTime() >= window.to.getTime()) return { failure: invalidWindow('from must be before to') };
	return { window, currency: query.currency ?? DEFAULT_CURRENCY };
}

/** What PayFlow owes the merchant (or every merchant, for an unscoped admin). */
async function merchantPayable(ctx, currency) {
	if (ctx?.merchantId) {
		return unwrap(await ledgerService.getMerchantBalance(ctx.merchantId, currency)).balance;
	}
	const [row] = await LedgerAccount.aggregate([
		{ $match: { kind: LedgerAccountKind.MERCHANT_PAYABLE, currency } },
		{ $group: { _id: null, balance: { $sum: '$balance' } } },
	]);
	return row?.balance ?? 0;
}

/**
 * GET /core/dashboard/overview
 * @param {{ from?: Date, to?: Date, currency?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} DashboardOverview
 */
async function getOverview(query = {}, ctx) {
	const { window, currency, failure } = prepare(query);
	if (failure) return failure;

	const [payments] = await Payment.aggregate([
		{ $match: scopedMatch(ctx, window, currency) },
		{
			$group: {
				_id: null,
				...paymentCounters,
				gatewayFee: sumIn('$status', CapturedPaymentStatuses, { $ifNull: ['$fees.gatewayFee', 0] }),
				platformFee: sumIn('$status', CapturedPaymentStatuses, { $ifNull: ['$fees.platformFee', 0] }),
				fallbackPayments: { $sum: { $cond: [{ $gt: ['$attemptCount', 1] }, 1, 0] } },
				fallbackRecovered: {
					$sum: {
						$cond: [{ $and: [{ $gt: ['$attemptCount', 1] }, { $in: ['$status', SUCCESSFUL_STATUSES] }] }, 1, 0],
					},
				},
				attemptedPayments: { $sum: { $cond: [{ $gt: ['$attemptCount', 0] }, 1, 0] } },
				attemptSum: { $sum: { $cond: [{ $gt: ['$attemptCount', 0] }, '$attemptCount', 0] } },
			},
		},
	]);
	const [refunds] = await Refund.aggregate([
		{ $match: scopedMatch(ctx, window, currency) },
		{
			$group: {
				_id: null,
				total: { $sum: 1 },
				processed: countIn('$status', [RefundStatus.PROCESSED]),
				pending: countIn('$status', [RefundStatus.PENDING]),
				failed: countIn('$status', [RefundStatus.FAILED]),
				refundedAmount: sumIn('$status', [RefundStatus.PROCESSED], '$amount'),
			},
		},
	]);

	const p = {
		...EMPTY_COUNTERS,
		gatewayFee: 0,
		platformFee: 0,
		fallbackPayments: 0,
		fallbackRecovered: 0,
		attemptedPayments: 0,
		attemptSum: 0,
		...payments,
	};
	const r = { total: 0, processed: 0, pending: 0, failed: 0, refundedAmount: 0, ...refunds };

	return ok({
		period: { from: window.from, to: window.to },
		currency,
		payments: {
			total: p.payments,
			captured: p.captured,
			authorized: p.authorized,
			pending: p.pending,
			failed: p.failed,
			cancelled: p.cancelled,
			successRate: successRateOf(p),
		},
		volume: {
			capturedAmount: p.capturedAmount,
			refundedAmount: r.refundedAmount,
			netAmount: p.capturedAmount - r.refundedAmount,
			averageTicket: p.captured > 0 ? Math.round(p.capturedAmount / p.captured) : 0,
		},
		fees: { gatewayFee: p.gatewayFee, platformFee: p.platformFee },
		refunds: { total: r.total, processed: r.processed, pending: r.pending, failed: r.failed },
		routing: {
			fallbackPayments: p.fallbackPayments,
			fallbackRecovered: p.fallbackRecovered,
			averageAttempts: p.attemptedPayments > 0 ? Math.round((p.attemptSum / p.attemptedPayments) * 100) / 100 : 0,
		},
		balance: { merchantPayable: await merchantPayable(ctx, currency) },
	});
}

/** Start of the UTC hour / day that contains `date`. */
function bucketFloor(date, interval) {
	const floored = new Date(date.getTime());
	if (interval === 'day') floored.setUTCHours(0, 0, 0, 0);
	else floored.setUTCMinutes(0, 0, 0);
	return floored;
}

/**
 * GET /core/dashboard/timeseries
 * @param {{ from?: Date, to?: Date, currency?: string, interval?: 'hour'|'day' }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} [{ bucketStart, payments, captured, failed, capturedAmount, refundedAmount,
 *          successRate }] ascending, empty buckets included
 */
async function getTimeseries(query = {}, ctx) {
	const { window, currency, failure } = prepare(query);
	if (failure) return failure;
	const interval = query.interval === 'day' ? 'day' : 'hour';

	const first = bucketFloor(window.from, interval);
	const bucketCount = Math.ceil((window.to.getTime() - first.getTime()) / INTERVAL_MS[interval]);
	if (bucketCount > MAX_BUCKETS) return invalidWindow(`at most ${MAX_BUCKETS} buckets per series; use interval=day`);

	const bucketOf = { $dateTrunc: { date: '$createdAt', unit: interval, timezone: 'UTC' } };
	const paymentRows = await Payment.aggregate([
		{ $match: scopedMatch(ctx, window, currency) },
		{ $group: { _id: bucketOf, ...paymentCounters } },
	]);
	const refundRows = await Refund.aggregate([
		{ $match: { ...scopedMatch(ctx, window, currency), status: RefundStatus.PROCESSED } },
		{ $group: { _id: bucketOf, refundedAmount: { $sum: '$amount' } } },
	]);
	const paymentsByBucket = new Map(paymentRows.map((row) => [row._id.getTime(), row]));
	const refundsByBucket = new Map(refundRows.map((row) => [row._id.getTime(), row.refundedAmount]));

	const series = [];
	for (let index = 0; index < bucketCount; index++) {
		const bucketStart = new Date(first.getTime() + index * INTERVAL_MS[interval]);
		const row = { ...EMPTY_COUNTERS, ...paymentsByBucket.get(bucketStart.getTime()) };
		series.push({
			bucketStart,
			payments: row.payments,
			captured: row.captured,
			failed: row.failed,
			capturedAmount: row.capturedAmount,
			refundedAmount: refundsByBucket.get(bucketStart.getTime()) ?? 0,
			successRate: successRateOf(row),
		});
	}
	return ok(series);
}

/**
 * GET /core/dashboard/gateways: per-gateway performance in the window.
 *   successRate   captured-or-authorized / settled payments the gateway ended up with
 *   avgLatencyMs  mean latency of the gateway's attempts
 *   fallbackWins  payments this gateway completed as attempt 2 or later
 *   attempts      attempts sent to the gateway (the routing engine's traffic)
 *   trafficShare  attempts / attempts on every gateway
 *   fallbackRate  share of the gateway's attempts that failed over to another gateway
 *                 (retryable failure or timeout)
 * @param {{ from?: Date, to?: Date, currency?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} one row per configured gateway, by priority
 */
async function getGatewayPerformance(query = {}, ctx) {
	const { window, currency, failure } = prepare(query);
	if (failure) return failure;

	const gateways = await listGateways();
	const codes = gateways.map((gateway) => gateway.code);
	const paymentRows = await Payment.aggregate([
		{ $match: { ...scopedMatch(ctx, window, currency), gatewayCode: { $in: codes } } },
		{
			$group: {
				_id: '$gatewayCode',
				...paymentCounters,
				fallbackWins: {
					$sum: {
						$cond: [{ $and: [{ $gt: ['$attemptCount', 1] }, { $in: ['$status', SUCCESSFUL_STATUSES] }] }, 1, 0],
					},
				},
			},
		},
	]);
	const attemptRows = await PaymentAttempt.aggregate([
		{
			$match: {
				gatewayCode: { $in: codes },
				createdAt: { $gte: window.from, $lt: window.to },
				currency,
				...(ctx?.merchantId ? { merchantId: ctx.merchantId } : {}),
			},
		},
		{
			$group: {
				_id: '$gatewayCode',
				attempts: { $sum: 1 },
				latencySum: { $sum: { $ifNull: ['$latencyMs', 0] } },
				latencyCount: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$latencyMs', null] }, null] }, 1, 0] } },
				failedOver: {
					$sum: {
						$cond: [
							{
								$or: [
									{ $eq: ['$status', AttemptStatus.TIMEOUT] },
									{
										$and: [
											{ $eq: ['$status', AttemptStatus.FAILED] },
											{ $eq: [{ $ifNull: ['$error.retryable', false] }, true] },
										],
									},
								],
							},
							1,
							0,
						],
					},
				},
			},
		},
	]);

	const paymentsBy = new Map(paymentRows.map((row) => [row._id, row]));
	const attemptsBy = new Map(attemptRows.map((row) => [row._id, row]));
	const totalAttempts = attemptRows.reduce((sum, row) => sum + row.attempts, 0);

	return ok(
		gateways.map((gateway) => {
			const payments = { ...EMPTY_COUNTERS, fallbackWins: 0, ...paymentsBy.get(gateway.code) };
			const attempts = { attempts: 0, latencySum: 0, latencyCount: 0, failedOver: 0, ...attemptsBy.get(gateway.code) };
			return {
				gatewayCode: gateway.code,
				name: gateway.name,
				healthStatus: gateway.health?.status ?? HealthStatus.UP,
				circuitState: gateway.circuit?.state ?? CircuitState.CLOSED,
				payments: payments.payments,
				captured: payments.captured,
				failed: payments.failed,
				successRate: successRateOf(payments),
				capturedAmount: payments.capturedAmount,
				avgLatencyMs: attempts.latencyCount > 0 ? Math.round(attempts.latencySum / attempts.latencyCount) : 0,
				fallbackWins: payments.fallbackWins,
				attempts: attempts.attempts,
				trafficShare: ratio(attempts.attempts, totalAttempts),
				fallbackRate: ratio(attempts.failedOver, attempts.attempts),
			};
		})
	);
}

/**
 * GET /core/dashboard/methods
 * @param {{ from?: Date, to?: Date, currency?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} [{ method, payments, captured, successRate, capturedAmount }], busiest first
 */
async function getMethodBreakdown(query = {}, ctx) {
	const { window, currency, failure } = prepare(query);
	if (failure) return failure;
	const rows = await Payment.aggregate([
		{ $match: scopedMatch(ctx, window, currency) },
		{ $group: { _id: '$method', ...paymentCounters } },
		{ $sort: { payments: -1, _id: 1 } },
	]);
	return ok(
		rows.map((row) => ({
			method: row._id,
			payments: row.payments,
			captured: row.captured,
			successRate: successRateOf(row),
			capturedAmount: row.capturedAmount,
		}))
	);
}

/**
 * GET /core/dashboard/failures: failed payments by failure code.
 * @param {{ from?: Date, to?: Date, currency?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} [{ code, count, share }], most frequent first
 */
async function getFailureBreakdown(query = {}, ctx) {
	const { window, currency, failure } = prepare(query);
	if (failure) return failure;
	const rows = await Payment.aggregate([
		{ $match: { ...scopedMatch(ctx, window, currency), status: PaymentStatus.FAILED } },
		{ $group: { _id: { $ifNull: ['$failure.code', 'UNKNOWN'] }, count: { $sum: 1 } } },
		{ $sort: { count: -1, _id: 1 } },
	]);
	const total = rows.reduce((sum, row) => sum + row.count, 0);
	return ok(rows.map((row) => ({ code: row._id, count: row.count, share: ratio(row.count, total) })));
}

/**
 * GET /core/dashboard/system (admin): job queue, webhook backlog, open discrepancies and the
 * gateways that cannot take traffic (health DOWN or circuit OPEN). Webhook figures follow the
 * admin's merchant selection.
 * @param {object} query unused (no window: these are current figures)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} { jobs, webhooks: { pending, retrying, failedLast24h }, openDiscrepancies, gatewaysDown }
 */
async function getSystemStatus(query, ctx) {
	const merchantFilter = ctx?.merchantId ? { merchantId: ctx.merchantId } : {};
	const since = new Date(Date.now() - DEFAULT_WINDOW_MS);
	const jobs = await queue.stats();
	const pending = await WebhookDelivery.countDocuments({
		...merchantFilter,
		status: { $in: [WebhookDeliveryStatus.PENDING, WebhookDeliveryStatus.DELIVERING] },
	});
	const retrying = await WebhookDelivery.countDocuments({ ...merchantFilter, status: WebhookDeliveryStatus.RETRYING });
	const failedLast24h = await WebhookDelivery.countDocuments({
		...merchantFilter,
		status: WebhookDeliveryStatus.FAILED,
		createdAt: { $gte: since },
	});
	const openDiscrepancies = await ReconciliationDiscrepancy.countDocuments({
		status: DiscrepancyStatus.OPEN,
		...(ctx?.merchantId ? { merchantId: ctx.merchantId } : {}),
	});
	const down = await Gateway.find({
		$or: [{ 'health.status': HealthStatus.DOWN }, { 'circuit.state': CircuitState.OPEN }],
	})
		.select('code')
		.sort({ code: 1 })
		.lean();
	return ok({
		jobs,
		webhooks: { pending, retrying, failedLast24h },
		openDiscrepancies,
		gatewaysDown: down.map((gateway) => gateway.code),
	});
}

Object.assign(module.exports, {
	getOverview,
	getTimeseries,
	getGatewayPerformance,
	getMethodBreakdown,
	getFailureBreakdown,
	getSystemStatus,
});
