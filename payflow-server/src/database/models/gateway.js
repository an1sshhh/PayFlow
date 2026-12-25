const { HealthStatus, CircuitState } = require('../../types/gatewayOutcome.js');
const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

const credentialField = new Schema(
	{
		key: { type: String, required: true },
		label: { type: String, required: true },
		secret: { type: Boolean, required: true },
		required: { type: Boolean, required: true },
		help: String,
	},
	SUB
);

const feeSchema = new Schema(
	{
		percentBps: { type: Number, default: 0, min: 0, max: 10000 },
		fixed: moneyField({ default: 0, min: 0 }),
	},
	SUB
);

// One fee model per payment method; null = the gateway does not support the method.
const feesSchema = new Schema(
	{
		card: { type: feeSchema, default: null },
		upi: { type: feeSchema, default: null },
		netbanking: { type: feeSchema, default: null },
		wallet: { type: feeSchema, default: null },
	},
	SUB
);

const limitsSchema = new Schema(
	{
		minAmount: moneyField({ default: 100, min: 0 }),
		maxAmount: moneyField({ default: 100000000, min: 1 }),
	},
	SUB
);

const healthSchema = new Schema(
	{
		status: { type: String, default: HealthStatus.UP }, // HealthStatus
		lastCheckedAt: { type: Date, default: null },
		lastUpAt: { type: Date, default: null },
		lastDownAt: { type: Date, default: null },
		consecutiveFailures: { type: Number, default: 0 },
		consecutiveSuccesses: { type: Number, default: 0 },
		lastLatencyMs: { type: Number, default: null },
		lastError: { type: String, default: null },
	},
	SUB
);

const circuitSchema = new Schema(
	{
		state: { type: String, default: CircuitState.CLOSED }, // CircuitState
		consecutiveFailures: { type: Number, default: 0 },
		openedAt: { type: Date, default: null },
		nextProbeAt: { type: Date, default: null },
		lastTransitionAt: { type: Date, default: null },
		reason: { type: String, default: null },
	},
	SUB
);

/**
 * Registry entry of one acquirer: commercial terms (estimated fees used by routing), limits,
 * routing eligibility, live health and merchant credential definitions. Merchant values are
 * stored separately in merchant_gateway_credentials.
 */
const gatewaySchema = new Schema(
	{
		_id: idField('gateway'),
		code: { type: String, required: true }, // gateway code (e.g. 'razorpay'); used in URLs and references
		name: { type: String, required: true, trim: true, maxlength: 80 },
		extraCredentialFields: { type: [credentialField], default: undefined },
		// true = created at runtime (POST /core/gateways) without an integration: the row only carries
		// credential field definitions; it is never routed, probed or synced. Set at creation, never
		// patched. Declared here because filters on undeclared paths are stripped (strictQuery).
		credentialsOnly: { type: Boolean, default: false },
		description: { type: String, default: '', maxlength: 300 },
		enabled: { type: Boolean, default: true }, // platform switch
		priority: { type: Number, default: 100, min: 1 }, // 1 = most preferred
		supportedMethods: { type: [String], default: [] }, // PaymentMethod[]
		supportedCurrencies: { type: [String], default: [] }, // Currency[]
		fees: { type: feesSchema, default: () => ({}) },
		limits: { type: limitsSchema, default: () => ({}) },
		health: { type: healthSchema, default: () => ({}) },
		circuit: { type: circuitSchema, default: () => ({}) },
	},
	baseOptions('gateways')
);

// Every lookup of a gateway is by its code.
gatewaySchema.index({ code: 1 }, { unique: true });
// Routing loads the enabled gateways in priority order.
gatewaySchema.index({ enabled: 1, priority: 1 });

module.exports = defineModel('Gateway', gatewaySchema, 'gateways');
