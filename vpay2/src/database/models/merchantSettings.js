const { DEFAULT_CURRENCY, CaptureMode } = require('../../types/paymentMethods.js');
const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

// Routing is manual (rules, then the merchant's acquirer priority): only the fallback is set here.
const routingSettingsSchema = new Schema(
	{
		fallbackEnabled: { type: Boolean, default: true },
		maxAttempts: { type: Number, default: 3, min: 1, max: 3 },
	},
	SUB
);

const pricingSchema = new Schema(
	{
		platformFeeBps: { type: Number, default: 25, min: 0, max: 10000 },
		platformFeeFixed: moneyField({ default: 0, min: 0 }),
	},
	SUB
);

const limitsSchema = new Schema(
	{
		minAmount: moneyField({ default: 100, min: 1 }),
		maxAmount: moneyField({ default: 50000000, min: 1 }),
	},
	SUB
);

// Merchant-wide permissions (Merchant edit > OTHER SETTINGS), both enforced: allowRefund off refuses
// every refund (409 REFUND_NOT_ALLOWED); allowStatusCheck off refuses the merchant API's payment and
// refund reads (403 STATUS_CHECK_NOT_ALLOWED).
const permissionsSchema = new Schema(
	{
		allowRefund: { type: Boolean, default: true },
		allowStatusCheck: { type: Boolean, default: true },
	},
	SUB
);

// An extra contact of the merchant. Stored only: nothing sends to it.
const contactSchema = new Schema(
	{
		name: { type: String, required: true, trim: true, maxlength: 120 },
		phone: { type: String, default: null, trim: true, maxlength: 16 },
		email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
	},
	SUB
);

const methodSwitchSchema = new Schema({ enabled: { type: Boolean, default: true } }, SUB);

// `banks` / `wallets`: the string 'all' (every active master) or an array of master codes.
const netbankingSwitchSchema = new Schema(
	{
		enabled: { type: Boolean, default: true },
		banks: { type: Schema.Types.Mixed, default: 'all' },
	},
	SUB
);

const walletSwitchSchema = new Schema(
	{
		enabled: { type: Boolean, default: true },
		wallets: { type: Schema.Types.Mixed, default: 'all' },
	},
	SUB
);

// The merchant's payment methods (Bank Services, PUT /core/merchants/:id/payment-methods). STORED
// ONLY: payment creation and routing never read them; the hosted checkout narrows the acquirer's
// page with them (src/modules/merchant/paymentMethods.js). A document saved before this field
// existed reads as the defaults (everything on, 'all').
const paymentMethodsSchema = new Schema(
	{
		card: { type: methodSwitchSchema, default: () => ({}) },
		upi: { type: methodSwitchSchema, default: () => ({}) },
		netbanking: { type: netbankingSwitchSchema, default: () => ({}) },
		wallet: { type: walletSwitchSchema, default: () => ({}) },
		updatedAt: { type: Date, default: null }, // last PUT
		updatedBy: { type: String, default: null }, // user id
	},
	SUB
);

/** The merchant-specific payment configuration. Exactly one document per merchant. */
const merchantSettingsSchema = new Schema(
	{
		_id: idField('merchantSettings'),
		merchantId: { type: String, required: true },
		defaultCurrency: { type: String, default: DEFAULT_CURRENCY }, // Currency
		captureMode: { type: String, default: CaptureMode.AUTO }, // CaptureMode
		// PAY-IN on/off (PUT /core/merchants/:id/acquirers). Off = routing rejects every gateway.
		allowPayin: { type: Boolean, default: true },
		routing: { type: routingSettingsSchema, default: () => ({}) },
		pricing: { type: pricingSchema, default: () => ({}) },
		limits: { type: limitsSchema, default: () => ({}) },
		paymentMethods: { type: paymentMethodsSchema, default: () => ({}) },
		permissions: { type: permissionsSchema, default: () => ({}) },
		contacts: { type: [contactSchema], default: [] }, // at most 20 (schema/merchant.js)
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('merchant_settings')
);

// One settings document per merchant; also the lookup path of every payment creation.
merchantSettingsSchema.index({ merchantId: 1 }, { unique: true });
// "Is this bank / wallet code used by a merchant?" (renaming a master code).
merchantSettingsSchema.index({ 'paymentMethods.netbanking.banks': 1 });
merchantSettingsSchema.index({ 'paymentMethods.wallet.wallets': 1 });

module.exports = defineModel('MerchantSettings', merchantSettingsSchema, 'merchant_settings');
