const { Joi, runValidation, id, plainText, paginationQuery } = require('./common.js');
const { COUNTRY_CODES, toCountryCode } = require('../types/countries.js');
const {
	MASTER_CODE_PATTERN,
	MasterCardTypes,
	PaymentMethodKind,
	PaymentMethodKinds,
} = require('../types/paymentMethodMasters.js');

/**
 * Validation of the payment-method masters, the BIN mapping, a gateway's services and a merchant's
 * payment methods (docs/CONTRACT.md 13.20, 13.21, 13.6 and 13.2). Free-text fields refuse
 * { } [ ] like the panel forms.
 */

/** A master code: trimmed, upper-cased, then 1-40 characters of A-Z 0-9 _ . - */
const masterCode = Joi.string()
	.trim()
	.uppercase()
	.pattern(MASTER_CODE_PATTERN)
	.messages({ 'string.pattern.base': '{{#label}} must be 1-40 characters of A-Z 0-9 _ . -' });

const masterName = plainText(100).min(1);
const cardType = Joi.string()
	.trim()
	.uppercase()
	.valid(...MasterCardTypes)
	.messages({ 'any.only': `{{#label}} must be one of ${MasterCardTypes.join(', ')}` });

/** Sorts the master list accepts. */
const PAYMENT_METHOD_SORTS = Object.freeze(['code', '-code', 'name', '-name', '-createdAt']);

/** Most entries a bank / wallet list in a request may hold. */
const MAX_METHOD_LIST = 500;

const kindParam = Joi.object({
	kind: Joi.string()
		.valid(...PaymentMethodKinds)
		.required()
		.messages({ 'any.only': `{{#label}} must be one of ${PaymentMethodKinds.join(', ')}` }),
});
const paymentMethodIdParam = Joi.object({
	kind: kindParam.extract('kind'),
	paymentMethodId: id('paymentMethod').required(),
});

/** Fields of a master by kind: cardType only on cards, popular only on banks. */
function masterFields(kind) {
	return {
		code: masterCode,
		name: masterName,
		active: Joi.boolean(),
		cardType: kind === PaymentMethodKind.CARDS ? cardType : Joi.any().forbidden(),
		popular: kind === PaymentMethodKind.BANKS ? Joi.boolean() : Joi.any().forbidden(),
	};
}

function createMasterSchema(kind) {
	const fields = masterFields(kind);
	return Joi.object({
		...fields,
		code: fields.code.required(),
		name: fields.name.required(),
		active: fields.active.default(true),
		...(kind === PaymentMethodKind.CARDS ? { cardType: fields.cardType.required() } : {}),
		...(kind === PaymentMethodKind.BANKS ? { popular: fields.popular.default(false) } : {}),
	});
}

function updateMasterSchema(kind) {
	return Joi.object(masterFields(kind)).min(1).messages({ 'object.min': 'Provide at least one field to update' });
}

const CREATE_MASTER_SCHEMAS = Object.fromEntries(PaymentMethodKinds.map((kind) => [kind, createMasterSchema(kind)]));
const UPDATE_MASTER_SCHEMAS = Object.fromEntries(PaymentMethodKinds.map((kind) => [kind, updateMasterSchema(kind)]));

const listMastersQuerySchema = Joi.object({
	...paginationQuery,
	search: Joi.string().trim().max(100).allow(''),
	active: Joi.boolean(),
	cardType,
	sort: Joi.string()
		.valid(...PAYMENT_METHOD_SORTS)
		.default('name')
		.messages({ 'any.only': `{{#label}} must be one of ${PAYMENT_METHOD_SORTS.join(', ')}` }),
});

// --- BIN mapping ---

const BIN_PATTERN = /^\d{6,8}$/;
const binValue = Joi.string()
	.trim()
	.pattern(BIN_PATTERN)
	.messages({ 'string.pattern.base': '{{#label}} must be 6-8 digits' });
const country = Joi.string()
	.trim()
	.uppercase()
	.valid(...COUNTRY_CODES)
	.messages({ 'any.only': '{{#label}} must be an ISO-3166 alpha-2 country code such as IN' });
const binFields = {
	country,
	bankCode: plainText(40).min(1),
	cardType: plainText(40).min(1),
	binFrom: binValue,
	binTo: binValue,
	active: Joi.boolean(),
};

/** Sorts the BIN list accepts. */
const BIN_RANGE_SORTS = Object.freeze(['binFrom', '-binFrom', 'createdAt', '-createdAt']);

const createBinRangeSchema = Joi.object({
	...binFields,
	country: binFields.country.required(),
	bankCode: binFields.bankCode.required(),
	cardType: binFields.cardType.required(),
	binFrom: binFields.binFrom.required(),
	binTo: binFields.binTo.required(),
	active: binFields.active.default(true),
});
const updateBinRangeSchema = Joi.object(binFields)
	.min(1)
	.messages({ 'object.min': 'Provide at least one field to update' });
const binRangeIdParam = Joi.object({ binRangeId: id('binRange').required() });
const listBinRangesQuerySchema = Joi.object({
	...paginationQuery,
	search: Joi.string().trim().max(40).allow(''),
	country,
	active: Joi.boolean(),
	sort: Joi.string()
		.valid(...BIN_RANGE_SORTS)
		.default('-createdAt')
		.messages({ 'any.only': `{{#label}} must be one of ${BIN_RANGE_SORTS.join(', ')}` }),
});

/**
 * @returns {{ path: string, message: string }[]} what is wrong with a BIN range as a whole: both
 *          ends the same length, binFrom <= binTo (issues on `<prefix>binTo`)
 */
function binRangeIssues(binFrom, binTo, prefix = '') {
	if (binFrom.length !== binTo.length) {
		return [{ path: `${prefix}binTo`, message: 'binTo must have as many digits as binFrom' }];
	}
	if (binFrom > binTo) {
		return [{ path: `${prefix}binTo`, message: 'binTo must be greater than or equal to binFrom' }];
	}
	return [];
}

/** One data row of a BIN CSV upload (keys = the lower-cased header names). */
const binCsvRowSchema = Joi.object({
	country: Joi.string()
		.trim()
		.required()
		.custom((value, helpers) => toCountryCode(value) ?? helpers.error('any.invalid'))
		.messages({ 'any.invalid': '{{#label}} must be an ISO-3166 alpha-2 code or a known country name' }),
	bank: binFields.bankCode.required(),
	type: binFields.cardType.required(),
	bin_from: binFields.binFrom.required(),
	bin_to: binFields.binTo.required(),
}).prefs({ messages: { 'string.empty': '{{#label}} is required' } });

/**
 * One data row of a BIN CSV upload. Issue paths are `rows.<n>.<column>` (n = the 1-based data row,
 * the header not counted); the country may be a two-letter code or a common country name.
 * @param {Record<string, string>} row cells by lower-cased header name
 * @param {number} rowNumber 1-based data row number
 * @returns validation; data `{ country, bankCode, cardType, binFrom, binTo }`
 */
function validateBinCsvRow(row, rowNumber) {
	const validation = runValidation(binCsvRowSchema, row);
	const prefix = `rows.${rowNumber}.`;
	if (!validation.success) {
		const issues = validation.details.issues.map((issue) => ({
			path: `${prefix}${issue.path}`,
			message: `row ${rowNumber}: ${issue.message}`,
		}));
		return { success: false, message: issues[0].message, data: null, details: { issues } };
	}
	const { country: countryCode, bank, type, bin_from: binFrom, bin_to: binTo } = validation.data;
	const rangeIssues = binRangeIssues(binFrom, binTo).map(() => ({
		path: `${prefix}bin_to`,
		message: `row ${rowNumber}: bin_to must have as many digits as bin_from and be greater than or equal to it`,
	}));
	if (rangeIssues.length > 0) {
		return { success: false, message: rangeIssues[0].message, data: null, details: { issues: rangeIssues } };
	}
	return {
		success: true,
		message: 'OK',
		data: { country: countryCode, bankCode: bank, cardType: type, binFrom, binTo },
	};
}

// --- Gateway services ---

const ACQUIRER_CODE_PATTERN = /^[A-Za-z0-9_.-]{0,40}$/;
const serviceRow = Joi.object({
	code: masterCode.required(),
	selected: Joi.boolean().required(),
	acquirerCode: Joi.string()
		.trim()
		.allow('')
		.pattern(ACQUIRER_CODE_PATTERN)
		.default('')
		.messages({ 'string.pattern.base': '{{#label}} must be 0-40 characters of A-Z a-z 0-9 _ . -' }),
	description: plainText(200).allow('').default(''),
});
const switchOnly = Joi.object({ enabled: Joi.boolean().required() });
const replaceServicesSchema = Joi.object({
	services: Joi.object({
		card: switchOnly,
		upi: switchOnly,
		netbanking: Joi.object({ enabled: Joi.boolean(), banks: Joi.array().items(serviceRow).max(MAX_METHOD_LIST) }).min(
			1
		),
		wallet: Joi.object({ enabled: Joi.boolean(), wallets: Joi.array().items(serviceRow).max(MAX_METHOD_LIST) }).min(1),
	})
		.min(1)
		.required()
		.messages({ 'object.min': 'Provide at least one service' }),
});

/** @returns {{ path: string, message: string }[]} one issue per entry that repeats an earlier code */
function duplicateIssues(values, pathOf) {
	const seen = new Map();
	const issues = [];
	values.forEach((value, index) => {
		if (seen.has(value)) {
			issues.push({ path: pathOf(index), message: `${value} is listed twice (also at position ${seen.get(value)})` });
		} else {
			seen.set(value, index);
		}
	});
	return issues;
}

/** @private validation result of `issues` (or the passed validation when there are none) */
function withIssues(validation, issues) {
	if (issues.length === 0) return validation;
	return { success: false, message: issues[0].message, data: null, details: { issues } };
}

// --- Merchant payment methods ---

const codeList = Joi.alternatives().conditional(Joi.array(), {
	then: Joi.array().items(masterCode).max(MAX_METHOD_LIST),
	otherwise: Joi.string().valid('all').messages({ 'any.only': '{{#label}} must be "all" or a list of codes' }),
});
const merchantPaymentMethodsSchema = Joi.object({
	card: switchOnly.required(),
	upi: switchOnly.required(),
	netbanking: Joi.object({ enabled: Joi.boolean().required(), banks: codeList.default('all') }).required(),
	wallet: Joi.object({ enabled: Joi.boolean().required(), wallets: codeList.default('all') }).required(),
});

// --- Validators ---

/** @returns validation of the `:kind` path parameter */
const validateKindParam = (params) => runValidation(kindParam, params, { query: true });
/** @returns validation of the `:kind` + `:paymentMethodId` path parameters */
const validatePaymentMethodIdParam = (params) => runValidation(paymentMethodIdParam, params, { query: true });
/** @returns validation of GET /core/payment-methods/:kind */
const validateListPaymentMethods = (query) => runValidation(listMastersQuerySchema, query, { query: true });
/** @returns validation of POST /core/payment-methods/:kind (fields depend on the kind) */
const validateCreatePaymentMethod = (kind, body) => runValidation(CREATE_MASTER_SCHEMAS[kind], body);
/** @returns validation of PATCH /core/payment-methods/:kind/:paymentMethodId */
const validateUpdatePaymentMethod = (kind, body) => runValidation(UPDATE_MASTER_SCHEMAS[kind], body);

/** @returns validation of the `:binRangeId` path parameter */
const validateBinRangeIdParam = (params) => runValidation(binRangeIdParam, params, { query: true });
/** @returns validation of GET /core/payment-methods/bins */
const validateListBinRanges = (query) => runValidation(listBinRangesQuerySchema, query, { query: true });
/** @returns validation of POST /core/payment-methods/bins (both ends the same length, binFrom <= binTo) */
function validateCreateBinRange(body) {
	const validation = runValidation(createBinRangeSchema, body);
	if (!validation.success) return validation;
	return withIssues(validation, binRangeIssues(validation.data.binFrom, validation.data.binTo));
}
/** @returns validation of PATCH /core/payment-methods/bins/:binRangeId (the merged range is checked by the service) */
const validateUpdateBinRange = (body) => runValidation(updateBinRangeSchema, body);

/**
 * PUT /core/gateways/:gatewayCode/services - shape, and codes unique within each list (issue path
 * `services.netbanking.banks.<i>.code` / `services.wallet.wallets.<i>.code`). Whether each code
 * exists in the masters is checked by the service.
 */
function validateReplaceGatewayServices(body) {
	const validation = runValidation(replaceServicesSchema, body);
	if (!validation.success) return validation;
	const { netbanking, wallet } = validation.data.services;
	const issues = [
		...duplicateIssues(
			(netbanking?.banks ?? []).map((row) => row.code),
			(index) => `services.netbanking.banks.${index}.code`
		),
		...duplicateIssues(
			(wallet?.wallets ?? []).map((row) => row.code),
			(index) => `services.wallet.wallets.${index}.code`
		),
	];
	return withIssues(validation, issues);
}

/**
 * PUT /core/merchants/:merchantId/payment-methods - shape, and codes unique within each list
 * (issue path `netbanking.banks.<i>` / `wallet.wallets.<i>`). Whether each code exists in the
 * masters is checked by the service.
 */
function validateReplaceMerchantPaymentMethods(body) {
	const validation = runValidation(merchantPaymentMethodsSchema, body);
	if (!validation.success) return validation;
	const { netbanking, wallet } = validation.data;
	const issues = [
		...(Array.isArray(netbanking.banks)
			? duplicateIssues(netbanking.banks, (index) => `netbanking.banks.${index}`)
			: []),
		...(Array.isArray(wallet.wallets) ? duplicateIssues(wallet.wallets, (index) => `wallet.wallets.${index}`) : []),
	];
	return withIssues(validation, issues);
}

module.exports = {
	BIN_PATTERN,
	MAX_METHOD_LIST,
	PAYMENT_METHOD_SORTS,
	BIN_RANGE_SORTS,
	masterCode,
	binRangeIssues,
	validateKindParam,
	validatePaymentMethodIdParam,
	validateListPaymentMethods,
	validateCreatePaymentMethod,
	validateUpdatePaymentMethod,
	validateBinRangeIdParam,
	validateListBinRanges,
	validateCreateBinRange,
	validateUpdateBinRange,
	validateBinCsvRow,
	validateReplaceGatewayServices,
	validateReplaceMerchantPaymentMethods,
};
