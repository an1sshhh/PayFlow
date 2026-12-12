const { RoutingStrategy } = require('../../types/routingStrategy.js');
const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

// Every present condition must match. null bound / empty list = "any".
const conditionsSchema = new Schema(
	{
		amountMin: moneyField({ default: null }), // inclusive
		amountMax: moneyField({ default: null }), // inclusive
		methods: { type: [String], default: [] }, // PaymentMethod[]
		currencies: { type: [String], default: [] }, // Currency[]
		cardNetworks: { type: [String], default: [] }, // CardNetwork[]
	},
	SUB
);

const weightsSchema = new Schema(
	{
		successRate: { type: Number, default: 0, min: 0, max: 100 },
		cost: { type: Number, default: 0, min: 0, max: 100 },
		latency: { type: Number, default: 0, min: 0, max: 100 },
		priority: { type: Number, default: 0, min: 0, max: 100 },
	},
	SUB
);

/** A merchant-specific routing rule. The first enabled rule (by priority) whose conditions match wins. */
const routingRuleSchema = new Schema(
	{
		_id: idField('routingRule'),
		// null = a global rule (managed by admins, evaluated for every merchant after its own rules).
		merchantId: { type: String, default: null },
		name: { type: String, required: true, trim: true, maxlength: 120 },
		description: { type: String, default: '', maxlength: 500 },
		enabled: { type: Boolean, default: true },
		priority: { type: Number, default: 100, min: 1, max: 10000 }, // lower is evaluated first
		conditions: { type: conditionsSchema, default: () => ({}) },
		strategy: { type: String, default: RoutingStrategy.SUCCESS_RATE }, // RoutingStrategy
		// Explicit order of preference (GatewayCode[]): the order used by the PRIORITY strategy.
		preferredGateways: { type: [String], default: [] },
		// When not empty ONLY these gateways are eligible.
		forcedGateways: { type: [String], default: [] },
		// Never route matching payments to these gateways.
		blockedGateways: { type: [String], default: [] },
		weights: { type: weightsSchema, default: null }, // for WEIGHTED; null = merchant weights
		matchCount: { type: Number, default: 0 }, // maintained by the routing engine
		lastMatchedAt: { type: Date, default: null },
		createdBy: { type: String, default: null }, // user id
	},
	baseOptions('routing_rules')
);

// Rule evaluation: the merchant's enabled rules in priority order (createdAt breaks ties).
routingRuleSchema.index({ merchantId: 1, enabled: 1, priority: 1, createdAt: 1 });

module.exports = defineModel('RoutingRule', routingRuleSchema, 'routing_rules');
