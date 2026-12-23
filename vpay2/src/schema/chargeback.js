const { Joi, runValidation, amount } = require('./common.js');
const { ChargebackOutcomes } = require('../types/chargebackStatus.js');

/**
 * Joi validators of chargebacks (docs/CONTRACT.md 8.11 and 13.8).
 * Every function returns `{ success, message, data }` (see runValidation in common.js).
 */

const note = Joi.string().trim().min(1).max(1000);

const createChargebackSchema = Joi.object({
	// Disputed amount in minor units; defaults to what is still captured (captured - refunded).
	amount: amount.optional(),
	reason: note.required(),
});

const resolveChargebackSchema = Joi.object({
	status: Joi.string()
		.valid(...ChargebackOutcomes)
		.required()
		.messages({ 'any.only': 'status must be WON or LOST' }),
	resolutionNote: note.required(),
});

const validateCreateChargeback = (body) => runValidation(createChargebackSchema, body);
const validateResolveChargeback = (body) => runValidation(resolveChargebackSchema, body);

module.exports = { validateCreateChargeback, validateResolveChargeback };
