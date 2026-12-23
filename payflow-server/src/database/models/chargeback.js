const { ChargebackStatus } = require('../../types/chargebackStatus.js');
const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

const actorSchema = new Schema(
	{
		type: { type: String, required: true }, // ActorType
		id: { type: String, required: true },
	},
	SUB
);

/**
 * A chargeback raised against a captured payment (docs/CONTRACT.md 8.11). Case tracking only:
 * nothing is posted to the ledger and the payment's status does not change. One per payment.
 */
const chargebackSchema = new Schema(
	{
		_id: idField('chargeback'),
		paymentId: { type: String, required: true },
		merchantId: { type: String, required: true },
		amount: moneyField({ required: true, min: 1 }), // disputed amount, minor units
		currency: { type: String, required: true },
		status: { type: String, default: ChargebackStatus.OPEN }, // ChargebackStatus
		reason: { type: String, required: true, maxlength: 1000 },
		resolutionNote: { type: String, default: null, maxlength: 1000 },
		createdBy: { type: actorSchema, required: true },
		resolvedBy: { type: actorSchema, default: null },
		resolvedAt: { type: Date, default: null },
		version: { type: Number, default: 0 },
	},
	baseOptions('chargebacks')
);

// One chargeback per payment.
chargebackSchema.index({ paymentId: 1 }, { unique: true });
// Merchant and platform lists, newest first, optionally by status.
chargebackSchema.index({ merchantId: 1, createdAt: -1 });
chargebackSchema.index({ status: 1, createdAt: -1 });

module.exports = defineModel('Chargeback', chargebackSchema, 'chargebacks');
