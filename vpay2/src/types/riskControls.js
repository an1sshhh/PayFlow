const { PaymentStatus } = require('./paymentStatus.js');

/**
 * A merchant's risk controls (Merchant > Velocity & Monitoring; docs/CONTRACT.md 8.9 and 13.2):
 * monitoring rules and velocity limits, enforced when a payment is created, before routing.
 */

/** `failure.details.rule` of a payment refused with RISK_RULE_BLOCKED. */
const RiskRule = Object.freeze({
	IP_NOT_WHITELISTED: 'IP_NOT_WHITELISTED',
	CURRENCY_NOT_ALLOWED: 'CURRENCY_NOT_ALLOWED',
	EMAIL_BLOCKED: 'EMAIL_BLOCKED',
	DOMAIN_BLOCKED: 'DOMAIN_BLOCKED',
	PHONE_BLOCKED: 'PHONE_BLOCKED',
	VPA_BLOCKED: 'VPA_BLOCKED',
});

/** The lists of `monitoringRules`. */
const MonitoringRuleLists = Object.freeze([
	'whitelistIps',
	'blockedEmails',
	'blockedPhones',
	'blockedVpas',
	'blockedDomains',
	'allowedCurrencies',
]);

/** Period windows of the velocity limits, smallest first (the order they are checked in). */
const VelocityPeriods = Object.freeze(['daily', 'weekly', 'monthly', 'quarterly', 'halfYearly', 'yearly']);

/** Per-transaction limits: one per PaymentMethod (card covers debit and credit). */
const VelocityMethods = Object.freeze(['card', 'upi', 'wallet', 'netbanking']);

/** `failure.details.scope` of VELOCITY_LIMIT_EXCEEDED and of each reached threshold. */
const VelocityScope = Object.freeze({
	PER_TRANSACTION: 'PER_TRANSACTION',
	PERIOD: 'PERIOD',
});

/** Payment statuses whose amount counts toward the period totals (refunds do not reduce them). */
const VelocityCountedStatuses = Object.freeze([
	PaymentStatus.CREATED,
	PaymentStatus.PENDING,
	PaymentStatus.AUTHORIZED,
	PaymentStatus.CAPTURED,
	PaymentStatus.PARTIALLY_REFUNDED,
	PaymentStatus.REFUNDED,
]);

/** Time zone of the period windows (fixed UTC+05:30, no daylight saving). */
const VELOCITY_TIMEZONE = 'Asia/Kolkata';

/** Most entries one monitoring rule list may hold. */
const MAX_RULE_LIST = 500;

module.exports = {
	RiskRule,
	MonitoringRuleLists,
	VelocityPeriods,
	VelocityMethods,
	VelocityScope,
	VelocityCountedStatuses,
	VELOCITY_TIMEZONE,
	MAX_RULE_LIST,
};
