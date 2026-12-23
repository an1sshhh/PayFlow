const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

/** The logo of a master: the sniffed bytes (png / jpeg / webp, at most 200 KB). Never in a list. */
const logoSchema = new Schema(
	{
		data: { type: Buffer, required: true },
		contentType: { type: String, required: true }, // LogoContentType
		size: { type: Number, required: true }, // bytes
		updatedAt: { type: Date, default: null },
	},
	SUB
);

/**
 * One entry of the payment-method masters (Masters > Payment Methods): a card network (per card
 * type), a UPI app, a net-banking bank or a wallet. Codes are unique per kind (cards: per code +
 * cardType). Never deleted: an entry that is no longer offered is deactivated (`active: false`).
 * Defaults are seeded at boot, insert-only (src/modules/paymentMethod/defaults.js).
 */
const paymentMethodSchema = new Schema(
	{
		_id: idField('paymentMethod'),
		kind: { type: String, required: true }, // PaymentMethodKind
		// 1-40 characters of A-Z 0-9 _ . - (validated by src/schema/paymentMethod.js); stored upper-case.
		code: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 },
		name: { type: String, required: true, trim: true, maxlength: 100 },
		active: { type: Boolean, default: true },
		cardType: { type: String, default: null }, // MasterCardType; cards only, null for the other kinds
		popular: { type: Boolean, default: false }, // banks only (always false for the other kinds)
		hasLogo: { type: Boolean, default: false },
		logo: { type: logoSchema, default: null, select: false },
		// `kind:code:cardType` of a seeded default (src/modules/paymentMethod/defaults.js), so a default
		// an admin renamed is not inserted again; null for entries created through the API. Internal.
		defaultKey: { type: String, default: null, select: false },
		createdBy: { type: String, default: null }, // user id
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('payment_methods', { hidden: ['logo', 'defaultKey'] })
);

// Unique per kind; cards per code + card type (cardType is null for every other kind).
paymentMethodSchema.index({ kind: 1, code: 1, cardType: 1 }, { unique: true });
// Lists and options of one kind, ordered by name.
paymentMethodSchema.index({ kind: 1, active: 1, name: 1 });
paymentMethodSchema.index(
	{ defaultKey: 1 },
	{ unique: true, partialFilterExpression: { defaultKey: { $type: 'string' } } }
);
paymentMethodSchema.index({ kind: 1, createdAt: -1, _id: -1 });

module.exports = defineModel('PaymentMethod', paymentMethodSchema, 'payment_methods');
