const { Joi, runValidation, isoDate, csvList, paginationQuery } = require('./common.js');
const { ApiKeyStatus } = require('../types/roles.js');

const MAX_ROTATION_GRACE_HOURS = 168;

const listApiKeysSchema = Joi.object({
	...paginationQuery,
	status: csvList(Object.values(ApiKeyStatus)),
});

const createApiKeySchema = Joi.object({
	name: Joi.string().trim().min(1).max(80).required(),
	expiresAt: isoDate.greater('now').allow(null).messages({ 'date.greater': '{{#label}} must be in the future' }),
});

const rotateApiKeySchema = Joi.object({
	// 0 = the old key stops working immediately. Omitted = the configured grace period (24 h).
	expireOldInHours: Joi.number().integer().min(0).max(MAX_ROTATION_GRACE_HOURS),
});

/** GET /core/api-keys */
const validateListApiKeys = (query) => runValidation(listApiKeysSchema, query, { query: true });
/** POST /core/api-keys */
const validateCreateApiKey = (payload) => runValidation(createApiKeySchema, payload);
/** POST /core/api-keys/:keyId/rotate */
const validateRotateApiKey = (payload) => runValidation(rotateApiKeySchema, payload);

module.exports = { validateListApiKeys, validateCreateApiKey, validateRotateApiKey };
