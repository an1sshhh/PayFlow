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
		// Always PRIORITY (routing is manual; older rules are migrated at boot by migrateRoutingSettings).
		strategy: { type: String, default: RoutingStrategy.PRIORITY },
		// Explicit order of preference (GatewayCode[]): tried first, then the merchant's acquirer priority.
		preferredGateways: { type: [String], default: [] },
		// When not empty ONLY these gateways are eligible.
		forcedGateways: { type: [String], default: [] },
		// Never route matching payments to these gateways.
		blockedGateways: { type: [String], default: [] },
		matchCount: { type: Number, default: 0 }, // maintained by the routing engine
		lastMatchedAt: { type: Date, default: null },
		createdBy: { type: String, default: null }, // user id
	},
	baseOptions('routing_rules')
);

// Rule evaluation: the merchant's enabled rules in priority order (createdAt breaks ties).
routingRuleSchema.index({ merchantId: 1, enabled: 1, priority: 1, createdAt: 1 });

module.exports = defineModel('RoutingRule', routingRuleSchema, 'routing_rules');
