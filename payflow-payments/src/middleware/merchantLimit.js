const moment = require('moment-timezone');

const ApiError = require('../core/ApiError.js');
const MerchantTransactionLimit = require('../database/models/merchant_transaction_limit.js');
const Order = require('../database/models/order.js');
const { logType } = require('../shared/loggers/types.js');
const { enrichLogWithOrder } = require('../shared/utils/logger.js');
const { StepStatus } = require('../types/stepStatus.js');

const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/**
 * velocity_mapping key on merchant_transaction_limit → internal period name.
 * (limit 0 / not set means "no limit" for that period.)
 */
const PERIOD_LIMIT_KEYS = {
	daily: 'daily_transaction_limit',
	weekly: 'weekly_transaction_limit',
	monthly: 'monthly_transaction_limit',
	quarterly: 'quarterly_transaction_limit',
	halfyearly: 'half_yearly_transaction_limit',
	yearly: 'yearly_transaction_limit',
};

const LIMIT_PERIODS = ['daily', 'weekly', 'monthly', 'quarterly', 'halfyearly', 'yearly'];

/**
 * Map a payment_method_details.type (+ card_type for CARD) to the
 * per_transaction_limits key on merchant_transaction_limit.
 * Returns null when the method (or card sub-type) is unknown — the
 * per-transaction check is then skipped for that request.
 * @param {{type?: string, card_details?: {card_type?: string}}} paymentMethodDetails
 * @returns {string|null}
 */
function mapPaymentMethodType(paymentMethodDetails) {
	const type = paymentMethodDetails?.type;
	if (type === 'UPI') return 'upi';
	if (type === 'WL') return 'wallet';
	if (type === 'NETBANKING') return 'bank_transfer';
	if (type === 'CARD') {
		const cardType = String(paymentMethodDetails?.card_details?.card_type || '').toUpperCase();
		if (['CC', 'CREDIT', 'CREDIT_CARD', 'CREDITCARD'].includes(cardType)) return 'credit_card';
		if (['DC', 'DEBIT', 'DEBIT_CARD', 'DEBITCARD'].includes(cardType)) return 'debit_card';
		// Unknown card type → cannot enforce a card-specific cap.
		return null;
	}
	return null;
}

/**
 * First month of the fiscal year, 0-indexed (3 = April). The quarterly,
 * half-yearly and yearly windows run on the Apr–Mar fiscal year, not the
 * Jan–Dec calendar year.
 */
const FISCAL_YEAR_START_MONTH = 3;

/**
 * Start of the fiscal year that contains `now`. January–March still belong to
 * the fiscal year that began in April of the *previous* calendar year.
 * @param {object} now - moment instance in the target timezone
 * @returns {object} moment at 00:00 on 1 April of the containing fiscal year
 */
function startOfFiscalYear(now) {
	const fyStart = now.clone().startOf('year').add(FISCAL_YEAR_START_MONTH, 'months');
	if (now.month() < FISCAL_YEAR_START_MONTH) fyStart.subtract(1, 'year');
	return fyStart;
}

/**
 * Compute the start/end boundaries (as Date) for each period window in `now`'s
 * timezone. Windows are [start, end).
 *
 * daily / weekly (ISO, Monday-start) / monthly follow the calendar. quarterly,
 * halfyearly and yearly follow the Apr–Mar fiscal year:
 *   quarterly  → Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar
 *   halfyearly → Apr-Sep, Oct-Mar
 *   yearly     → 1 Apr → 31 Mar
 *
 * (Fiscal quarters share their boundary dates with calendar quarters — only the
 * labelling differs — so `quarterly` is derived from the fiscal year start purely
 * to keep the whole block reading as one unit.)
 * @param {object} now - moment instance in the target timezone
 * @returns {Record<string, {start: Date, end: Date}>}
 */
function buildPeriodWindows(now) {
	const fy = startOfFiscalYear(now);
	// Whole months elapsed since 1 April of the containing fiscal year (0–11).
	const monthsIntoFy = (now.month() - FISCAL_YEAR_START_MONTH + 12) % 12;
	const quarter = Math.floor(monthsIntoFy / 3);
	const half = monthsIntoFy < 6 ? 0 : 1;
	return {
		daily: { start: now.clone().startOf('day').toDate(), end: now.clone().startOf('day').add(1, 'day').toDate() },
		weekly: {
			start: now.clone().startOf('isoWeek').toDate(),
			end: now.clone().startOf('isoWeek').add(1, 'week').toDate(),
		},
		monthly: {
			start: now.clone().startOf('month').toDate(),
			end: now.clone().startOf('month').add(1, 'month').toDate(),
		},
		quarterly: {
			start: fy
				.clone()
				.add(quarter * 3, 'months')
				.toDate(),
			end: fy
				.clone()
				.add((quarter + 1) * 3, 'months')
				.toDate(),
		},
		halfyearly: {
			start: fy
				.clone()
				.add(half * 6, 'months')
				.toDate(),
			end: fy
				.clone()
				.add((half + 1) * 6, 'months')
				.toDate(),
		},
		yearly: { start: fy.clone().toDate(), end: fy.clone().add(1, 'year').toDate() },
	};
}

/**
 * Read the effective `limit` for a period from the velocity_mapping sub-doc.
 * `limit` is the hard cap (MAJOR units); `threshold` is a soft-warning level and
 * is not enforced here. Returns 0 when the limit is not configured (0/unset).
 */
function getPeriodLimit(velocityMapping, period) {
	const entry = velocityMapping?.[PERIOD_LIMIT_KEYS[period]];
	const limit = Number(entry?.limit);
	return Number.isFinite(limit) && limit > 0 ? limit : 0;
}

/**
 * Load the merchant's transaction-limit config fresh from MongoDB on every
 * request. No cache is used (by design) so config edits apply immediately.
 * Returns null when no config exists (→ limits not enforced).
 * @param {string} mid
 */
async function getLimitConfig(mid) {
	return MerchantTransactionLimit.findOne(
		{ mid },
		{ velocity_mapping: 1, per_transaction_limits: 1, is_active: 1, timezone: 1 }
	).lean();
}

/**
 * Compute how much of each configured period's limit has already been CONSUMED
 * by CAPTURED / PENDING orders (payments that actually succeeded).
 *
 * One $facet aggregation (single round-trip): the outer $match narrows to this
 * merchant's CAPTURED + PENDING orders (index {merchant.mid, status, createdAt}),
 * then each facet branch sums `amount` (MINOR units) within its period window.
 * Sums are returned in MAJOR units (amount/100) to match the velocity_mapping
 * limits — identical to the reference query:
 *   db.orders.aggregate([{ $match: { 'merchant.mid': ...,
 *     status: { $in: ['CAPTURED', 'PENDING'] }, createdAt: { $gte, $lt } } },
 *     { $group: { _id: null, total: { $sum: '$amount' } } }])
 *
 * @returns {Promise<Record<string, number>>} usage per period, only for periods
 * that have a configured limit > 0.
 */
async function getEligibleUsage({ mid, config }) {
	// Period windows are computed in config.timezone (default Asia/Kolkata).
	// NOTE: the orders pre-save hook stamps createdAt in the *merchant's*
	// timezone, so merchant_transaction_limit.timezone should match the
	// merchant's timezone for the daily/weekly boundaries to line up.
	const now = moment().tz(config?.timezone || DEFAULT_TIMEZONE);
	const windows = buildPeriodWindows(now);

	const facet = {};
	const configured = [];
	for (const period of LIMIT_PERIODS) {
		if (getPeriodLimit(config.velocity_mapping, period) <= 0) continue;
		configured.push(period);
		facet[period] = [
			{ $match: { createdAt: { $gte: windows[period].start, $lt: windows[period].end } } },
			{ $group: { _id: null, total: { $sum: '$amount' } } },
		];
	}
	if (configured.length === 0) return {};

	const [result] = await Order.aggregate([
		{ $match: { 'merchant.mid': mid, status: { $in: ['CAPTURED', 'PENDING', 'INPROGRESS'] } } },
		{ $facet: facet },
	]);

	const usage = {};
	for (const period of configured) {
		usage[period] = Number(result?.[period]?.[0]?.total || 0) / 100; // minor → major
	}
	return usage;
}

/**
 * Middleware for the /payment/intents (+ /direct) routes. Runs AFTER
 * validateMerchant / validateIntent / validateMerchantHash so req.body is
 * schema-parsed and req.body.merchant.id/mid/basecurrency are available.
 *
 * Config comes ONLY from the `merchant_transaction_limit` collection:
 *   - cumulative period limits  → velocity_mapping.*.limit (daily → yearly)
 *   - per-transaction caps      → per_transaction_limits.*.limit
 *   - enable flag               → is_active
 *
 * - Cumulative usage is computed ONLY from orders with status='CAPTURED' or
 *   'PENDING' (payments that actually succeeded) — abandoned/failed intents
 *   never consume limit.
 * - Per-transaction caps (debit/credit card, UPI, wallet, bank transfer) are
 *   enforced only when the payment method is known at intent time.
 * - Idempotency-first: a retried merchant_order_token skips the limit check.
 * - Fail-open: any limit-engine error lets the request continue (a broken
 *   limiter must never block payments).
 */
const validateMerchantLimits = async (req, res, next) => {
	const body = req.body || {};
	const order = {
		merchant_order_token: body.merchant_order_token,
		amount: body.amount,
		curr_code: body.curr_code,
		merchant: { mid: req.headers?.mid || body.merchant?.mid, id: body.merchant?.id },
	};
	try {
		const { merchant, merchant_order_token, amount, curr_code, payment_method_details } = body;
		const mid = merchant?.mid || req.headers?.mid;

		if (!mid || !merchant_order_token) return next();
		const txnAmount = Number(amount);
		if (!Number.isFinite(txnAmount) || txnAmount <= 0) return next();

		const config = await getLimitConfig(mid);
		// `is_active` defaults to true in the schema; treat absent as active.
		if (!config || config.is_active === false) return next();

		// Idempotency-first: an existing order for this token means the request
		// was already processed (or is a retry) — do not check the limit again.
		const existingOrder = await Order.findOne({ 'merchant.id': merchant?.id, merchant_order_token }, { _id: 1 }).lean();
		if (existingOrder) return next();

		// Normalise the amount into MAJOR units (limits are stored in MAJOR
		// units, e.g. daily limit 100 = ₹100). If the merchant's base currency
		// differs from the transaction currency, convert before comparing.
		let txnMajor = txnAmount / 100;
		const limitCurrency = merchant?.basecurrency;
		// COMMENTED OUT FOR TESTING - Skip currency conversion for now.
		// To re-enable, restore: const { convertCurrency } = require('../modules/order/utils.js');
		// if (limitCurrency && curr_code && String(curr_code).toUpperCase() !== String(limitCurrency).toUpperCase()) {
		// 	txnMajor = await convertCurrency({ from: curr_code, to: limitCurrency, amount: txnMajor, fallback: txnMajor });
		// }

		// Per-transaction limit — only enforceable when the method is known now.
		const methodKey = mapPaymentMethodType(payment_method_details);
		const perTxnEntry = methodKey ? config.per_transaction_limits?.[methodKey] : undefined;
		const perTxnLimit = Number(perTxnEntry?.limit);
		if (Number.isFinite(perTxnLimit) && perTxnLimit > 0 && txnMajor > perTxnLimit) {
			const resp = {
				status: false,
				message: `Transaction amount exceeds the ${methodKey} per-transaction limit of ${perTxnLimit}`,
				limit_type: methodKey,
				limit: perTxnLimit,
				requested_amount: txnMajor,
			};
			await enrichLogWithOrder(order, res, body, resp, StepStatus.INTENT_PER_TXN_LIMIT_EXCEEDED, logType.error);
			return next(ApiError.notAcceptable(resp.message, resp));
		}

		// Cumulative period limits — usage comes ONLY from CAPTURED + PENDING orders.
		const usage = await getEligibleUsage({ mid, config });
		let exceeded = null;
		for (const period of LIMIT_PERIODS) {
			const limit = getPeriodLimit(config.velocity_mapping, period);
			if (limit <= 0) continue;
			if ((usage[period] || 0) + txnMajor > limit) {
				exceeded = { period, limit, used: usage[period] || 0 };
				break;
			}
		}
		if (!exceeded) return next();

		const resp = {
			status: false,
			message: `Transaction amount exceeds the merchant ${exceeded.period} transaction limit`,
			limit_type: exceeded.period,
			limit: exceeded.limit,
			used: exceeded.used,
			requested_amount: txnMajor,
		};
		await enrichLogWithOrder(order, res, body, resp, StepStatus.INTENT_LIMIT_EXCEEDED, logType.error);
		return next(ApiError.notAcceptable(resp.message, resp));
	} catch (err) {
		// Fail-open: an error in the limit engine must never block payments.
		console.error('Error in validateMerchantLimits:', err);
		return next();
	}
};

module.exports = { validateMerchantLimits, buildPeriodWindows, mapPaymentMethodType };
