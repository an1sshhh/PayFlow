const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * The platform's own response codes (the "Status Codes" master): what a merchant is shown. Each
 * gateway maps the acquirer's raw codes onto these (GatewayStatusMapping). Never deleted: a code
 * that is no longer used is suspended (`active: false`).
 */
const statusCodeSchema = new Schema(
	{
		_id: idField('statusCode'),
		// 1-20 characters of A-Z 0-9 _ . - (validated by src/schema/statusCode.js); stored upper-case.
		code: { type: String, required: true, trim: true, uppercase: true, maxlength: 20 },
		description: { type: String, required: true, trim: true, maxlength: 200 },
		abbreviation: { type: String, required: true, trim: true, maxlength: 50 },
		message: { type: String, required: true, trim: true, maxlength: 300 }, // shown to merchants
		active: { type: Boolean, default: true },
		createdBy: { type: String, default: null }, // user id
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('status_codes')
);

statusCodeSchema.index({ code: 1 }, { unique: true });
// The default list order.
statusCodeSchema.index({ createdAt: -1, _id: -1 });

module.exports = defineModel('StatusCode', statusCodeSchema, 'status_codes');
