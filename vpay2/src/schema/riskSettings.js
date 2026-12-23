const { Joi, runValidation, currency, email, nonNegativeAmount } = require('./common.js');
const {
	ipv4ToInt,
	isVpa,
	normalizeDomain,
	normalizeIpv4,
	normalizePhone,
	PHONE_MAX_DIGITS,
	PHONE_MIN_DIGITS,
} = require('../shared/utils/riskMatch.js');
const { MAX_RULE_LIST, MonitoringRuleLists, VelocityMethods, VelocityPeriods } = require('../types/riskControls.js');

/**
 * Validation of a merchant's risk controls (docs/CONTRACT.md 13.2):
 * `PUT /core/merchants/:merchantId/monitoring-rules` and `PUT .../velocity-limits`.
 * Values are normalised here (src/shared/utils/riskMatch.js); a value that repeats an earlier one
 * of its list after normalisation is refused (issue path `monitoringRules.<list>.<index>`).
 */

const ipv4 = Joi.string()
	.trim()
	.max(15)
	.custom((value, helpers) => normalizeIpv4(value) ?? helpers.error('any.invalid'))
	.messages({ 'any.invalid': '{{#label}} must be an IPv4 address such as 203.0.113.10' });

const whitelistIp = Joi.object({
	value: ipv4.required(),
	rangeEnd: ipv4.allow(null).default(null),
	active: Joi.boolean().strict().default(true),
});

const phone = Joi.string()
	.trim()
	.max(30)
	.custom((value, helpers) => normalizePhone(value) ?? helpers.error('any.invalid'))
	.messages({
		'any.invalid': `{{#label}} must be a phone number of ${PHONE_MIN_DIGITS}-${PHONE_MAX_DIGITS} digits (spaces, + - ( ) . allowed)`,
	});

const domain = Joi.string()
	.trim()
	.max(300)
	.custom((value, helpers) => normalizeDomain(value) ?? helpers.error('any.invalid'))
	.messages({ 'any.invalid': '{{#label}} must be a domain such as example.com' });

const vpa = Joi.string()
	.trim()
	.lowercase()
	.max(164)
	.custom((value, helpers) => (isVpa(value) ? value : helpers.error('any.invalid')))
	.messages({ 'any.invalid': '{{#label}} must be a UPI ID such as name@bank' });

const list = (item) =>
	Joi.array()
		.items(item)
		.max(MAX_RULE_LIST)
		.default(() => []);

const monitoringRulesSchema = Joi.object({
	whitelistIps: list(whitelistIp),
	blockedEmails: list(email),
	blockedPhones: list(phone),
	blockedVpas: list(vpa),
	blockedDomains: list(domain),
	allowedCurrencies: list(currency),
});

const replaceMonitoringRulesSchema = Joi.object({ monitoringRules: monitoringRulesSchema.required() });

const thresholdLimit = Joi.object({
	threshold: nonNegativeAmount.default(0),
	limit: nonNegativeAmount.default(0),
}).default(() => ({ threshold: 0, limit: 0 }));

const entries = (keys) => {
	const shape = Object.fromEntries(keys.map((key) => [key, thresholdLimit]));
	return Joi.object(shape).default(() => Object.fromEntries(keys.map((key) => [key, { threshold: 0, limit: 0 }])));
};

const replaceVelocityLimitsSchema = Joi.object({
	velocityLimits: Joi.object({
		active: Joi.boolean().strict().required(),
		periods: entries(VelocityPeriods),
		perTransaction: entries(VelocityMethods),
	}).required(),
});

/** @private the key of an entry for duplicate detection */
function entryKey(listName, entry) {
	if (listName === 'whitelistIps') return `${entry.value}-${entry.rangeEnd ?? entry.value}`;
	return entry;
}

/** Ranges that end before they start, and entries repeated after normalisation. */
function monitoringRuleIssues(rules) {
	const issues = [];
	rules.whitelistIps.forEach((entry, index) => {
		if (entry.rangeEnd && ipv4ToInt(entry.rangeEnd) < ipv4ToInt(entry.value)) {
			issues.push({
				path: `monitoringRules.whitelistIps.${index}.rangeEnd`,
				message: `monitoringRules.whitelistIps[${index}].rangeEnd must not be lower than value`,
			});
		}
		// A range of one address is the address itself.
		if (entry.rangeEnd === entry.value) entry.rangeEnd = null;
	});
	for (const listName of MonitoringRuleLists) {
		const seen = new Map();
		rules[listName].forEach((entry, index) => {
			const key = entryKey(listName, entry);
			if (seen.has(key)) {
				issues.push({
					path: `monitoringRules.${listName}.${index}`,
					message: `monitoringRules.${listName}[${index}] repeats monitoringRules.${listName}[${seen.get(key)}]`,
				});
			} else seen.set(key, index);
		});
	}
	return issues;
}

/** threshold <= limit whenever both are set (> 0). */
function velocityLimitIssues(limits) {
	const issues = [];
	for (const [group, keys] of [
		['periods', VelocityPeriods],
		['perTransaction', VelocityMethods],
	]) {
		for (const key of keys) {
			const { threshold, limit } = limits[group][key];
			if (threshold > 0 && limit > 0 && threshold > limit) {
				issues.push({
					path: `velocityLimits.${group}.${key}.threshold`,
					message: `velocityLimits.${group}.${key}.threshold must not exceed its limit`,
				});
			}
		}
	}
	return issues;
}

function withIssues(result, check) {
	if (!result.success) return result;
	const issues = check(result.data);
	if (issues.length === 0) return result;
	return { success: false, message: issues[0].message, data: null, details: { issues } };
}

/** PUT /core/merchants/:merchantId/monitoring-rules */
const validateReplaceMonitoringRules = (payload) =>
	withIssues(runValidation(replaceMonitoringRulesSchema, payload), (data) =>
		monitoringRuleIssues(data.monitoringRules)
	);

/** PUT /core/merchants/:merchantId/velocity-limits */
const validateReplaceVelocityLimits = (payload) =>
	withIssues(runValidation(replaceVelocityLimitsSchema, payload), (data) => velocityLimitIssues(data.velocityLimits));

module.exports = { validateReplaceMonitoringRules, validateReplaceVelocityLimits };
