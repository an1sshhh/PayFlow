const { MerchantStatus } = require('../../types/roles.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** A business that accepts payments through PayFlow. Payment configuration lives in MerchantSettings. */
const merchantSchema = new Schema(
	{
		_id: idField('merchant'),
		name: { type: String, required: true, trim: true, maxlength: 120 },
		slug: { type: String, required: true, lowercase: true, trim: true, maxlength: 80 },
		legalName: { type: String, default: null, trim: true, maxlength: 200 },
		website: { type: String, default: null, trim: true, maxlength: 300 },
		businessType: { type: String, default: null, trim: true, maxlength: 80 },
		contactEmail: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
		status: { type: String, default: MerchantStatus.ACTIVE }, // MerchantStatus
	},
	baseOptions('merchants')
);

// Slug is the human readable handle of a merchant and must be unique.
merchantSchema.index({ slug: 1 }, { unique: true });
// Admin merchant list: filter by status, newest first.
merchantSchema.index({ status: 1, createdAt: -1 });

module.exports = defineModel('Merchant', merchantSchema, 'merchants');
