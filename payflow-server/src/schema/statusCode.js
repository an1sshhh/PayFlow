const { Joi, runValidation, id, plainText, paginationQuery } = require('./common.js');
const { MappableStatuses } = require('../types/statusMapping.js');

/**
 * Validation of the Status Codes master (/core/status-codes, docs/CONTRACT.md 13.19).
 * Free-text fields refuse { } [ ] like the panel form.
 */

/** A platform status code: 1-20 characters of A-Z 0-9 _ . -, trimmed and upper-cased first. */
const STATUS_CODE_PATTERN = /^[A-Z0-9_.-]{1,20}$/;
const statusCodeValue = Joi.string()
	.trim()
	.uppercase()
	.pattern(STATUS_CODE_PATTERN)
	.messages({ 'string.pattern.base': '{{#label}} must be 1-20 characters of A-Z 0-9 _ . -' });

/** Sorts the list accepts. */
const STATUS_CODE_SORTS = Object.freeze(['code', '-code', 'createdAt', '-createdAt']);

const statusCodeFields = {
	code: statusCodeValue,
	description: plainText(200).min(1),
	// The payment / refund status the code stands for: what a mapped acquirer answer moves to.
	abbreviation: Joi.string()
		.trim()
		.uppercase()
		.valid(...MappableStatuses)
		.messages({ 'any.only': `{{#label}} must be a payment or refund status: ${MappableStatuses.join(', ')}` }),
	message: plainText(300).min(1),
	active: Joi.boolean(),
};

const createStatusCodeSchema = Joi.object({
	...statusCodeFields,
	code: statusCodeFields.code.required(),
	description: statusCodeFields.description.required(),
	abbreviation: statusCodeFields.abbreviation.required(),
	message: statusCodeFields.message.required(),
	active: statusCodeFields.active.default(true),
});

const updateStatusCodeSchema = Joi.object(statusCodeFields)
	.min(1)
	.messages({ 'object.min': 'Provide at least one field to update' });

const statusCodeIdParam = Joi.object({ statusCodeId: id('statusCode').required() });

const listStatusCodesQuerySchema = Joi.object({
	...paginationQuery,
	code: Joi.string().trim().max(20).allow(''),
	description: Joi.string().trim().max(200).allow(''),
	active: Joi.boolean(),
	sort: Joi.string()
		.valid(...STATUS_CODE_SORTS)
		.default('-createdAt')
		.messages({ 'any.only': `{{#label}} must be one of ${STATUS_CODE_SORTS.join(', ')}` }),
});

/** @returns validation of POST /core/status-codes */
const validateCreateStatusCode = (body) => runValidation(createStatusCodeSchema, body);
/** @returns validation of PATCH /core/status-codes/:statusCodeId */
const validateUpdateStatusCode = (body) => runValidation(updateStatusCodeSchema, body);
/** @returns validation of the `:statusCodeId` path parameter */
const validateStatusCodeIdParam = (params) => runValidation(statusCodeIdParam, params, { query: true });
/** @returns validation of GET /core/status-codes */
const validateListStatusCodes = (query) => runValidation(listStatusCodesQuerySchema, query, { query: true });

module.exports = {
	STATUS_CODE_PATTERN,
	STATUS_CODE_SORTS,
	statusCodeValue,
	validateCreateStatusCode,
	validateUpdateStatusCode,
	validateStatusCodeIdParam,
	validateListStatusCodes,
};
