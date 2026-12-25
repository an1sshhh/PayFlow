const { Joi, runValidation, gatewayCode, plainText } = require('./common.js');

/**
 * Validation of a merchant's acquirer list (docs/CONTRACT.md 13.2, `PUT /core/merchants/:merchantId/acquirers`).
 *
 * Two steps, because the credential fields depend on the gateway:
 *  1. the controller checks the body (validateReplaceAcquirers): the shape of every entry, plus
 *     one entry per gateway code and unique priorities;
 *  2. the service checks each entry's credentials against the gateway's configured fields
 *     (validateAcquirerCredentials): unknown fields, required fields, patterns.
 *
 * No message ever repeats a credential value: they may be secrets (Joi's default pattern message,
 * which quotes the value, is replaced).
 */

const MAX_ACQUIRERS = 50;
const MAX_FIELDS = 20;
// Long enough for a PEM key (a 2048-bit RSA private key is about 1.7k characters).
const MAX_VALUE_LENGTH = 4096;
const MAX_SESSION_TIMEOUT_MINUTES = 1440;
const FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const credentialValue = Joi.string().trim().allow('').max(MAX_VALUE_LENGTH).messages({
	'string.pattern.base': '{{#label}} does not have the expected format',
});

const acquirerEntrySchema = Joi.object({
	title: plainText(100).min(1).required(),
	gatewayCode: Joi.string().trim().lowercase().concat(gatewayCode).required(),
	priority: Joi.number().integer().min(1).max(999).strict().required(),
	active: Joi.boolean().strict().default(true),
	allowRefund: Joi.boolean().strict().default(true),
	sessionTimeout: Joi.number().integer().min(0).max(MAX_SESSION_TIMEOUT_MINUTES).strict().default(0),
	credentials: Joi.object()
		.pattern(Joi.string().pattern(FIELD_KEY_PATTERN), credentialValue)
		.max(MAX_FIELDS)
		.default(() => ({})),
});

const replaceAcquirersSchema = Joi.object({
	paymentsEnabled: Joi.boolean().strict(),
	acquirers: Joi.array().items(acquirerEntrySchema).max(MAX_ACQUIRERS).required(),
});

/** One entry per gateway code and unique priorities, with the path of the later duplicate. */
function duplicateIssues(acquirers) {
	const issues = [];
	const codes = new Map();
	const priorities = new Map();
	acquirers.forEach((entry, index) => {
		if (codes.has(entry.gatewayCode)) {
			issues.push({
				path: `acquirers.${index}.gatewayCode`,
				message: `${entry.gatewayCode} is already in the list (acquirers.${codes.get(entry.gatewayCode)}): one entry per acquirer`,
			});
		} else codes.set(entry.gatewayCode, index);
		if (priorities.has(entry.priority)) {
			issues.push({
				path: `acquirers.${index}.priority`,
				message: `Priority ${entry.priority} is already used by acquirers.${priorities.get(entry.priority)}: priorities must be unique`,
			});
		} else priorities.set(entry.priority, index);
	});
	return issues;
}

/** PUT /core/merchants/:merchantId/acquirers - the list without the per-gateway credential rules */
const validateReplaceAcquirers = (payload) => {
	const result = runValidation(replaceAcquirersSchema, payload);
	if (!result.success) return result;
	const issues = duplicateIssues(result.data.acquirers);
	if (issues.length === 0) return result;
	return { success: false, message: issues[0].message, data: null, details: { issues } };
};

/**
 * One entry's credential values against its gateway's declared fields (called by the service).
 * A blank or omitted secret that is already stored keeps its value, so it is not required.
 * @param {import('../modules/payment/gateways/IGatewayClient').CredentialField[]} fields
 * @param {Record<string, string>} values blank values already removed
 * @param {{ storedSecretKeys?: string[] }} [options]
 */
const validateAcquirerCredentials = (fields, values, { storedSecretKeys = [] } = {}) => {
	const keys = {};
	for (const field of fields) {
		let rule = Joi.string().max(MAX_VALUE_LENGTH).messages({
			'string.pattern.base': '{{#label}} does not have the expected format',
		});
		if (field.pattern) rule = rule.pattern(new RegExp(field.pattern));
		const keepsStoredValue = field.secret === true && storedSecretKeys.includes(field.key);
		if (field.required && !keepsStoredValue) {
			rule = rule.required().messages({ 'any.required': `${field.label} is required` });
		}
		keys[field.key] = rule;
	}
	const schema = Joi.object(keys).messages({
		'object.unknown': '{{#label}} is not a credential field of this acquirer',
	});
	return runValidation(schema, values);
};

module.exports = {
	MAX_FIELDS,
	FIELD_KEY_PATTERN,
	validateReplaceAcquirers,
	validateAcquirerCredentials,
	MAX_ACQUIRERS,
	MAX_SESSION_TIMEOUT_MINUTES,
	MAX_VALUE_LENGTH,
};
