const { DEFAULT_CURRENCY, CaptureMode } = require('../../types/paymentMethods.js');
const { RoutingStrategy, DefaultRoutingWeights } = require('../../types/routingStrategy.js');
const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

const weightsSchema = new Schema(
	{
		successRate: { type: Number, default: DefaultRoutingWeights.successRate, min: 0, max: 100 },
		cost: { type: Number, default: DefaultRoutingWeights.cost, min: 0, max: 100 },
		latency: { type: Number, default: DefaultRoutingWeights.latency, min: 0, max: 100 },
		priority: { type: Number, default: DefaultRoutingWeights.priority, min: 0, max: 100 },
	},
	SUB
);

const routingSettingsSchema = new Schema(
	{
		defaultStrategy: { type: String, default: RoutingStrategy.SUCCESS_RATE }, // RoutingStrategy
		weights: { type: weightsSchema, default: () => ({}) },
		// Gateway codes this merchant may be routed to. Empty = every enabled gateway.
		enabledGateways: { type: [String], default: [] },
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

/** The merchant-specific payment configuration. Exactly one document per merchant. */
const merchantSettingsSchema = new Schema(
	{
		_id: idField('merchantSettings'),
		merchantId: { type: String, required: true },
		defaultCurrency: { type: String, default: DEFAULT_CURRENCY }, // Currency
		captureMode: { type: String, default: CaptureMode.AUTO }, // CaptureMode
		routing: { type: routingSettingsSchema, default: () => ({}) },
		pricing: { type: pricingSchema, default: () => ({}) },
		limits: { type: limitsSchema, default: () => ({}) },
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('merchant_settings')
);

// One settings document per merchant; also the lookup path of every payment creation.
merchantSettingsSchema.index({ merchantId: 1 }, { unique: true });

module.exports = defineModel('MerchantSettings', merchantSettingsSchema, 'merchant_settings');
