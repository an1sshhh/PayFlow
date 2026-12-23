const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

/** A gateway's override of one bank or wallet master. */
const serviceRowSchema = new Schema(
	{
		code: { type: String, required: true, uppercase: true, trim: true, maxlength: 40 }, // PaymentMethod (master) code
		selected: { type: Boolean, default: true },
		acquirerCode: { type: String, default: '', trim: true, maxlength: 40 }, // '' = the master code
		description: { type: String, default: '', trim: true, maxlength: 200 },
	},
	SUB
);

/**
 * The bank and wallet overrides of one gateway (Acquirer Configuration > Services Mapping / MOP
 * Settings). One document per gateway, created on the first save. The services' on / off flags are
 * NOT stored here: they are the gateway's `supportedMethods` (one source of truth, so routing and
 * the services screen can never disagree). A master without a row here counts as selected with no
 * acquirer code (src/modules/gateway/services.js).
 */
const gatewayServicesSchema = new Schema(
	{
		_id: idField('gatewayServices'),
		gatewayCode: { type: String, required: true },
		banks: { type: [serviceRowSchema], default: [] },
		wallets: { type: [serviceRowSchema], default: [] },
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('gateway_services')
);

gatewayServicesSchema.index({ gatewayCode: 1 }, { unique: true });
// "Is this bank / wallet code used by a gateway?" (renaming a master code).
gatewayServicesSchema.index({ 'banks.code': 1 });
gatewayServicesSchema.index({ 'wallets.code': 1 });

module.exports = defineModel('GatewayServices', gatewayServicesSchema, 'gateway_services');
