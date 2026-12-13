const { Joi, runValidation } = require('./common.js');
const { GatewayCredentialStatus } = require('../types/gatewayCredentialStatus.js');

/**
 * Validation of a merchant's gateway credentials (spec §8, /core/merchants/:merchantId/gateway-credentials).
 *
 * Two steps, because the fields depend on the gateway:
 *  1. the controller checks the body's shape (validateGatewayCredentialsBody): an object of
 *     string values;
 *  2. the service checks the values against the client's `credentialFields`
 *     (validateGatewayCredentialValues): unknown fields, required fields, patterns.
 *
 * No message ever repeats a value: credential values are secrets (Joi's default pattern message,
 * which quotes the value, is replaced).
 */

const MAX_FIELDS = 20;
const MAX_VALUE_LENGTH = 500;
const FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const credentialValue = Joi.string().trim().min(1).max(MAX_VALUE_LENGTH).messages({
	'string.pattern.base': '{{#label}} does not have the expected format',
});

const credentialsBodySchema = Joi.object()
	.pattern(Joi.string().pattern(FIELD_KEY_PATTERN), credentialValue)
	.max(MAX_FIELDS)
	.messages({ 'object.unknown': '{{#label}} is not a credential field' });

const credentialStatusSchema = Joi.object({
	status: Joi.string().valid(GatewayCredentialStatus.ACTIVE, GatewayCredentialStatus.DISABLED).required(),
});

/**
 * @param {import('../modules/payment/gateways/IGatewayClient').CredentialField[]} fields
 * @param {{ storedSecretKeys?: string[] }} options secret fields already stored: they may be omitted
 */
function credentialValuesSchema(fields, { storedSecretKeys = [] } = {}) {
	const keys = {};
	for (const field of fields) {
		let rule = credentialValue;
		if (field.pattern) rule = rule.pattern(new RegExp(field.pattern));
		const keepsStoredValue = field.secret === true && storedSecretKeys.includes(field.key);
		if (field.required && !keepsStoredValue) rule = rule.required();
		keys[field.key] = rule;
	}
	return Joi.object(keys).messages({ 'object.unknown': '{{#label}} is not a credential field of this gateway' });
}

/** PUT /core/merchants/:merchantId/gateway-credentials/:gatewayCode - shape of the body */
const validateGatewayCredentialsBody = (payload) => runValidation(credentialsBodySchema, payload);

/**
 * The values of a PUT against the gateway's declared fields (called by the service).
 * @param {import('../modules/payment/gateways/IGatewayClient').CredentialField[]} fields
 * @param {object} values
 * @param {{ storedSecretKeys?: string[] }} [options]
 */
const validateGatewayCredentialValues = (fields, values, options) =>
	runValidation(credentialValuesSchema(fields, options), values);

/** PATCH /core/merchants/:merchantId/gateway-credentials/:gatewayCode */
const validateGatewayCredentialStatus = (payload) => runValidation(credentialStatusSchema, payload);

module.exports = {
	validateGatewayCredentialsBody,
	validateGatewayCredentialValues,
	validateGatewayCredentialStatus,
	MAX_VALUE_LENGTH,
};
