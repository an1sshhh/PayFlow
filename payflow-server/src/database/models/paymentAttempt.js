const { AttemptStatus } = require('../../types/gatewayOutcome.js');
const {
	baseOptions,
	SUB,
	idField,
	moneyField,
	acquirerAccountField,
	defineModel,
	Schema,
} = require('../modelHelpers.js');

const errorSchema = new Schema(
	{
		code: { type: String, required: true }, // GatewayErrorCode
		message: { type: String, default: '' },
		retryable: { type: Boolean, default: false },
	},
	SUB
);

/** One authorize call to one gateway. A payment has 1..n attempts (n > 1 = automatic fallback). */
const paymentAttemptSchema = new Schema(
	{
		_id: idField('paymentAttempt'),
		paymentId: { type: String, required: true },
		merchantId: { type: String, required: true },
		gatewayCode: { type: String, required: true },
		sequence: { type: Number, required: true, min: 1 }, // 1-based order of the attempts
		isFallback: { type: Boolean, default: false }, // sequence > 1
		routingRank: { type: Number, default: null }, // rank of the gateway in the routing decision
		routingScore: { type: Number, default: null },
		status: { type: String, default: AttemptStatus.INITIATED }, // AttemptStatus
		amount: moneyField({ required: true }),
		currency: { type: String, required: true },
		method: { type: String, required: true },
		capture: { type: Boolean, default: true }, // true = authorize + capture in one call
		gatewayRef: { type: String, default: null },
		acquirerAccount: acquirerAccountField(), // the merchant's account this attempt was sent with
		error: { type: errorSchema, default: null },
		latencyMs: { type: Number, default: null },
		resolution: { type: String, default: null }, // AttemptResolution: final truth of PENDING / TIMEOUT
		resolvedAt: { type: Date, default: null },
		rawResponse: { type: Schema.Types.Mixed, default: null }, // gateway-native body
		startedAt: { type: Date, default: () => new Date() },
		completedAt: { type: Date, default: null },
	},
	baseOptions('payment_attempts')
);

// Attempts of a payment in order; also guarantees one attempt per sequence number.
paymentAttemptSchema.index({ paymentId: 1, sequence: 1 }, { unique: true });
// Gateway performance drill-down: attempts of a gateway over time.
paymentAttemptSchema.index({ gatewayCode: 1, createdAt: -1 });
// Timeout resolution: unresolved TIMEOUT / PENDING attempts.
paymentAttemptSchema.index({ status: 1, resolution: 1, createdAt: 1 });

module.exports = defineModel('PaymentAttempt', paymentAttemptSchema, 'payment_attempts');
