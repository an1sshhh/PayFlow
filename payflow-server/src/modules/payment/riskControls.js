const { formatMinor } = require('../../shared/utils/money.js');
const {
	clientIpv4,
	domainMatches,
	emailDomain,
	ipInEntry,
	normalizeEmail,
	normalizePhone,
	normalizeVpa,
	phoneMatches,
} = require('../../shared/utils/riskMatch.js');
const { PaymentFailureCode } = require('../../types/gatewayOutcome.js');
const { RiskRule, VelocityPeriods, VelocityScope } = require('../../types/riskControls.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const merchantRiskSettings = require('../merchant/riskSettings.js');

/**
 * The merchant's risk controls at payment creation (docs/CONTRACT.md 8.9), checked before routing:
 * monitoring rules first, then velocity limits. A refusal makes the payment FAILED without any
 * gateway call (failure RISK_RULE_BLOCKED / VELOCITY_LIMIT_EXCEEDED, retryable false).
 */

const RULE_MESSAGES = Object.freeze({
	[RiskRule.IP_NOT_WHITELISTED]: "The request's IP address is not on the merchant's IP whitelist",
	[RiskRule.CURRENCY_NOT_ALLOWED]: 'The currency is not allowed for this merchant',
	[RiskRule.EMAIL_BLOCKED]: "The customer's email address is blocked",
	[RiskRule.DOMAIN_BLOCKED]: "The customer's email domain is blocked",
	[RiskRule.PHONE_BLOCKED]: "The customer's phone number is blocked",
	[RiskRule.VPA_BLOCKED]: 'The UPI ID is blocked',
});

/**
 * The first monitoring rule the payment breaks, in this order: IP whitelist (merchant API calls
 * only, and only with at least one active entry), allowed currencies, email, email domain
 * (equal or subdomain), phone (equal digits or equal last 10 digits), UPI ID.
 * @param {object} rules normalised monitoringRules
 * @param {{ currency: string, customer?: object, methodDetails?: object }} draft
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {string|null} a RiskRule, or null when every rule passes
 */
function evaluateRules(rules, draft, ctx) {
	const activeIps = rules.whitelistIps.filter((entry) => entry.active);
	if (activeIps.length > 0 && ctx?.actor?.type === ActorType.API_KEY) {
		const ip = clientIpv4(ctx.ip);
		if (ip === null || !activeIps.some((entry) => ipInEntry(ip, entry))) return RiskRule.IP_NOT_WHITELISTED;
	}
	if (rules.allowedCurrencies.length > 0 && !rules.allowedCurrencies.includes(draft.currency)) {
		return RiskRule.CURRENCY_NOT_ALLOWED;
	}
	const email = normalizeEmail(draft.customer?.email);
	if (email && rules.blockedEmails.includes(email)) return RiskRule.EMAIL_BLOCKED;
	const domain = emailDomain(email);
	if (domain && rules.blockedDomains.some((blocked) => domainMatches(domain, blocked))) {
		return RiskRule.DOMAIN_BLOCKED;
	}
	const phone = normalizePhone(draft.customer?.phone ?? null);
	if (phone && rules.blockedPhones.some((blocked) => phoneMatches(phone, blocked))) return RiskRule.PHONE_BLOCKED;
	const vpa = normalizeVpa(draft.methodDetails?.upiVpa);
	if (vpa && rules.blockedVpas.includes(vpa)) return RiskRule.VPA_BLOCKED;
	return null;
}

/** True when the velocity limits are on and cover payments in `currency`. */
function limitsApply(limits, currency) {
	return limits.active === true && Boolean(limits.currency) && limits.currency === currency;
}

/**
 * Velocity limits of one new payment. Call only when limitsApply(), under
 * lockKey.merchantVelocity(merchantId), and insert the payment before releasing the lock.
 *  - per transaction (by `method`): amount > limit -> refused; amount >= threshold -> reached
 *  - periods (daily ... yearly): used + amount > limit -> refused; the payment takes the total
 *    from below the threshold to the threshold or above -> reached
 * The first refusal wins (per transaction, then the periods smallest first).
 * @param {object} limits normalised velocityLimits
 * @param {{ merchantId: string, amount: number, method: string }} draft
 * @param {Date} [now]
 * @returns {Promise<{ refusal: object|null, thresholds: object[] }>} refusal = failure.details
 */
async function checkVelocity(limits, draft, now = new Date()) {
	const thresholds = [];
	const { amount, method } = draft;
	const perTransaction = limits.perTransaction[method];
	if (perTransaction) {
		if (perTransaction.limit > 0 && amount > perTransaction.limit) {
			return {
				refusal: { scope: VelocityScope.PER_TRANSACTION, method, limit: perTransaction.limit, amount },
				thresholds: [],
			};
		}
		if (perTransaction.threshold > 0 && amount >= perTransaction.threshold) {
			thresholds.push({ scope: VelocityScope.PER_TRANSACTION, method, threshold: perTransaction.threshold, amount });
		}
	}

	const periods = VelocityPeriods.filter((period) => {
		const entry = limits.periods[period];
		return entry.limit > 0 || entry.threshold > 0;
	});
	if (periods.length > 0) {
		const usage = await merchantRiskSettings.periodUsage(draft.merchantId, limits.currency, now);
		for (const period of periods) {
			const { limit, threshold } = limits.periods[period];
			const { used, windowStart, windowEnd } = usage[period];
			if (limit > 0 && used + amount > limit) {
				return {
					refusal: { scope: VelocityScope.PERIOD, period, limit, used, amount, windowStart, windowEnd },
					thresholds: [],
				};
			}
			if (threshold > 0 && used < threshold && used + amount >= threshold) {
				thresholds.push({ scope: VelocityScope.PERIOD, period, threshold, used, amount });
			}
		}
	}
	return { refusal: null, thresholds };
}

/**
 * The failure and the timeline event of a refused payment.
 * @param {{ rule?: string|null, velocity?: object|null }} refusal
 * @param {string} currency
 * @returns {{ failure: object, event: object }}
 */
function refusalOf({ rule = null, velocity = null }, currency) {
	if (rule) {
		const message = `Refused by the merchant's monitoring rules: ${RULE_MESSAGES[rule]}`;
		return {
			failure: {
				code: PaymentFailureCode.RISK_RULE_BLOCKED,
				message,
				gatewayCode: null,
				retryable: false,
				details: { rule },
			},
			event: { type: StepStatus.RISK_RULE_BLOCKED, message, data: { rule } },
		};
	}
	const what =
		velocity.scope === VelocityScope.PER_TRANSACTION
			? `the ${velocity.method} per-transaction limit of ${formatMinor(velocity.limit, currency)}`
			: `the ${velocity.period} limit of ${formatMinor(velocity.limit, currency)} (${formatMinor(velocity.used, currency)} already used)`;
	const message = `Refused by the merchant's velocity limits: the payment would exceed ${what}`;
	return {
		failure: {
			code: PaymentFailureCode.VELOCITY_LIMIT_EXCEEDED,
			message,
			gatewayCode: null,
			retryable: false,
			details: velocity,
		},
		event: { type: StepStatus.VELOCITY_LIMIT_EXCEEDED, message, data: velocity },
	};
}

/** One line about the thresholds a payment reached. */
function thresholdMessage(thresholds, currency) {
	const parts = thresholds.map((item) =>
		item.scope === VelocityScope.PER_TRANSACTION
			? `${item.method} per-transaction threshold ${formatMinor(item.threshold, currency)}`
			: `${item.period} threshold ${formatMinor(item.threshold, currency)}`
	);
	return `Velocity threshold reached: ${parts.join(', ')}`;
}

module.exports = { evaluateRules, limitsApply, checkVelocity, refusalOf, thresholdMessage };
