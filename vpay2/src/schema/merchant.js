const { accountEmail, password, personName } = require('./auth.js');
const {
	Joi,
	runValidation,
	amount,
	nonNegativeAmount,
	bps,
	currency,
	csvList,
	paginationQuery,
} = require('./common.js');
const { CaptureMode } = require('../types/paymentMethods.js');
const { MerchantStatus } = require('../types/roles.js');

const merchantName = Joi.string().trim().min(2).max(120);
// Optional profile texts: an empty string or null clears the value.
const MAX_CONTACTS = 20;

const optionalText = (max) => Joi.string().trim().max(max).allow('', null);

const listMerchantsSchema = Joi.object({
	...paginationQuery,
	status: csvList(Object.values(MerchantStatus)),
	q: Joi.string().trim().max(100),
});

const createMerchantSchema = Joi.object({
	name: merchantName.required(),
	contactEmail: accountEmail.required(),
	legalName: optionalText(200),
	website: optionalText(300),
	businessType: optionalText(80),
	firstUser: Joi.object({
		email: accountEmail.required(),
		name: personName.required(),
		password: password.required(),
	}).required(),
});

const updateMerchantSchema = Joi.object({
	name: merchantName,
	contactEmail: accountEmail,
	legalName: optionalText(200),
	website: optionalText(300),
	businessType: optionalText(80),
})
	.min(1)
	.messages({ 'object.min': 'Provide at least one field to update' });

const updateMerchantStatusSchema = Joi.object({
	status: Joi.string()
		.valid(...Object.values(MerchantStatus))
		.required(),
	reason: optionalText(300),
});

const updateSettingsSchema = Joi.object({
	defaultCurrency: currency,
	captureMode: Joi.string().valid(...Object.values(CaptureMode)),
	routing: Joi.object({
		fallbackEnabled: Joi.boolean(),
		maxAttempts: Joi.number().integer().min(1).max(3),
	}).min(1),
	limits: Joi.object({ minAmount: amount, maxAmount: amount }).min(1),
	pricing: Joi.object({ platformFeeBps: bps, platformFeeFixed: nonNegativeAmount }).min(1),
	permissions: Joi.object({ allowRefund: Joi.boolean(), allowStatusCheck: Joi.boolean() }).min(1),
	// Replaces the whole list.
	contacts: Joi.array()
		.max(MAX_CONTACTS)
		.items(
			Joi.object({
				name: Joi.string().trim().min(1).max(120).required(),
				phone: Joi.string()
					.trim()
					.pattern(/^\+?[0-9]{6,15}$/)
					.allow(null)
					.default(null)
					.messages({ 'string.pattern.base': 'phone must be 6-15 digits, optionally starting with +' }),
				email: accountEmail.required(),
			})
		),
})
	.min(1)
	.messages({ 'object.min': 'Provide at least one setting to update' });

/** GET /core/merchants */
const validateListMerchants = (query) => runValidation(listMerchantsSchema, query, { query: true });
/** POST /core/merchants */
const validateCreateMerchant = (payload) => runValidation(createMerchantSchema, payload);
/** PATCH /core/merchants/:merchantId */
const validateUpdateMerchant = (payload) => runValidation(updateMerchantSchema, payload);
/** PATCH /core/merchants/:merchantId/status */
const validateUpdateMerchantStatus = (payload) => runValidation(updateMerchantStatusSchema, payload);
/** PATCH /core/merchants/:merchantId/settings */
const validateUpdateSettings = (payload) => runValidation(updateSettingsSchema, payload);

module.exports = {
	validateListMerchants,
	validateCreateMerchant,
	validateUpdateMerchant,
	validateUpdateMerchantStatus,
	validateUpdateSettings,
};
