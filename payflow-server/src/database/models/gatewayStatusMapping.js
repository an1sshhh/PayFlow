const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

/** One acquirer code and the platform status code it means. */
const mappingSchema = new Schema(
	{
		acquirerCode: { type: String, required: true, trim: true, maxlength: 64 }, // unique per gateway, case-insensitively
		transactionCode: { type: String, default: '', trim: true, maxlength: 64 },
		statusCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 20 }, // StatusCode.code
		description: { type: String, default: '', trim: true, maxlength: 200 },
	},
	SUB
);

/**
 * How one gateway's raw status / error codes translate into the platform's status codes
 * (StatusCode). One document per gateway; PUT /core/gateways/:gatewayCode/status-mapping
 * replaces `mappings` as a whole.
 */
const gatewayStatusMappingSchema = new Schema(
	{
		_id: idField('gatewayStatusMapping'),
		gatewayCode: { type: String, required: true },
		mappings: { type: [mappingSchema], default: [] },
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('gateway_status_mappings')
);

gatewayStatusMappingSchema.index({ gatewayCode: 1 }, { unique: true });
// "Is this status code used by a mapping?" (renaming a status code).
gatewayStatusMappingSchema.index({ 'mappings.statusCode': 1 });

module.exports = defineModel('GatewayStatusMapping', gatewayStatusMappingSchema, 'gateway_status_mappings');
