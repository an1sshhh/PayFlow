const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * BIN mapping (Masters > BIN Configuration): which bank and card type a range of card BINs belongs
 * to. Data only - PayFlow never sees a card number (card entry happens in the acquirer's checkout),
 * so nothing reads this at payment time. Active ranges of the same length never overlap (checked
 * by the service under lockKey.binRanges()). Hard delete is allowed.
 */
const binRangeSchema = new Schema(
	{
		_id: idField('binRange'),
		country: { type: String, required: true, uppercase: true, trim: true, maxlength: 2 }, // ISO-3166 alpha-2
		bankCode: { type: String, required: true, trim: true, maxlength: 40 }, // free text
		cardType: { type: String, required: true, trim: true, maxlength: 40 }, // free text, e.g. VISADC
		binFrom: { type: String, required: true }, // 6-8 digits
		binTo: { type: String, required: true }, // same length as binFrom, >= binFrom
		// binFrom.length, stored so the overlap check compares ranges of the same length only
		// (same-length digit strings compare as numbers do).
		binLength: { type: Number, required: true },
		active: { type: Boolean, default: true },
		createdBy: { type: String, default: null }, // user id
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('bin_ranges')
);

// The overlap check: active ranges of one length.
binRangeSchema.index({ binLength: 1, active: 1, binFrom: 1, binTo: 1 });
binRangeSchema.index({ createdAt: -1, _id: -1 });

module.exports = defineModel('BinRange', binRangeSchema, 'bin_ranges');
