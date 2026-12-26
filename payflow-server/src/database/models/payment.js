const { CaptureMode, DEFAULT_CURRENCY, PaymentSource } = require('../../types/paymentMethods.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const {
	baseOptions,
	SUB,
	idField,
	moneyField,
	acquirerAccountField,
	defineModel,
	Schema,
} = require('../modelHelpers.js');

const methodDetailsSchema = new Schema(
	{
		cardNetwork: { type: String, default: null }, // CardNetwork
		cardLast4: { type: String, default: null },
		upiVpa: { type: String, default: null },
		bankCode: { type: String, default: null },
		walletProvider: { type: String, default: null },
	},
	SUB
);

/**
 * The method the customer actually paid with, as the acquirer reported it (hosted checkout
 * read-back, callbacks, status reads; docs/CONTRACT.md 8.8). null until an answer carries it.
 * bankCode / walletCode are payment-method master codes when the acquirer's code maps back to a
 * master (through the gateway's services), else the acquirer's own code upper-cased.
 */
const paidMethodSchema = new Schema(
	{
		method: { type: String, default: null }, // PaymentMethod; null for a method PayFlow has no name for
		acquirerMethod: { type: String, default: null }, // the acquirer's own method name, e.g. 'emi'
		bankCode: { type: String, default: null },
		walletCode: { type: String, default: null },
		cardNetwork: { type: String, default: null }, // VISA | MASTERCARD | RUPAY | AMEX | DINERS | MAESTRO | JCB ...
		cardType: { type: String, default: null }, // CREDIT | DEBIT | PREPAID
	},
	SUB
);

const customerSchema = new Schema(
	{
		name: { type: String, default: null },
		email: { type: String, default: null },
		phone: { type: String, default: null },
	},
	SUB
);

const feesSchema = new Schema(
	{
		gatewayFee: moneyField({ default: 0 }),
		platformFee: moneyField({ default: 0 }),
		totalFee: moneyField({ default: 0 }),
	},
	SUB
);

const failureSchema = new Schema(
	{
		code: { type: String, required: true }, // PaymentFailureCode
		message: { type: String, default: '' },
		gatewayCode: { type: String, default: null },
		retryable: { type: Boolean, default: false },
		// More about the failure, when its code has any: the risk controls' refusals
		// (RISK_RULE_BLOCKED { rule }, VELOCITY_LIMIT_EXCEEDED { scope, ... }; docs/CONTRACT.md 8.9).
		details: { type: Schema.Types.Mixed, default: null },
	},
	SUB
);

const actorSchema = new Schema(
	{
		type: { type: String, required: true }, // ActorType
		id: { type: String, required: true },
	},
	SUB
);

/**
 * The spine of the system. Every state change is ONE guarded update:
 *   filter { _id, status: <expected> }  update { $set: {...}, $inc: { version: 1 } }
 * so two writers can never both move the same payment (optimistic concurrency).
 */
const paymentSchema = new Schema(
	{
		_id: idField('payment'),
		merchantId: { type: String, required: true },
		orderId: { type: String, default: null, maxlength: 80 }, // the merchant's own reference
		amount: moneyField({ required: true, min: 1 }), // requested
		currency: { type: String, default: DEFAULT_CURRENCY }, // Currency
		amountAuthorized: moneyField({ default: 0 }), // 0 until authorized, then = amount
		amountCaptured: moneyField({ default: 0 }), // <= amountAuthorized
		amountRefunded: moneyField({ default: 0 }), // sum of PROCESSED refunds
		amountRefundPending: moneyField({ default: 0 }), // sum of PENDING refunds (reserved)
		status: { type: String, default: PaymentStatus.CREATED }, // PaymentStatus
		method: { type: String, required: true }, // PaymentMethod
		methodDetails: { type: methodDetailsSchema, default: () => ({}) },
		paidMethod: { type: paidMethodSchema, default: null }, // what the customer actually paid with
		captureMode: { type: String, default: CaptureMode.AUTO }, // CaptureMode
		customer: { type: customerSchema, default: () => ({}) },
		description: { type: String, default: null, maxlength: 500 },
		metadata: { type: Schema.Types.Mixed, default: () => ({}) }, // Record<string, string>
		gatewayCode: { type: String, default: null }, // gateway of the current / last attempt
		gatewayRef: { type: String, default: null }, // the gateway's payment id once it accepted
		routing: { type: Schema.Types.Mixed, default: null }, // RoutingDecision snapshot
		attemptCount: { type: Number, default: 0 },
		fees: { type: feesSchema, default: () => ({}) }, // set at capture
		failure: { type: failureSchema, default: null },
		idempotencyKey: { type: String, default: null }, // value of the Idempotency-Key header
		source: { type: String, default: PaymentSource.API }, // PaymentSource
		createdBy: { type: actorSchema, required: true },
		simulate: { type: Schema.Types.Mixed, default: null }, // SimulateHint as supplied (test fixtures only)
		// What the customer must do to finish a PENDING payment, e.g. the hosted checkout page:
		// { type: 'redirect', url, expiresAt }. Cleared when the payment leaves PENDING.
		nextAction: { type: Schema.Types.Mixed, default: null },
		returnUrl: { type: String, default: null, maxlength: 2048 }, // hosted checkout: where the customer goes afterwards
		// The session timeout of the merchant's acquirer entry for the gateway the payment became
		// PENDING on, copied then (payment/sessionTimeout.js; a later edit of the entry changes
		// nothing): seconds, null = PayFlow default. pendingExpiresAt = createdAt + that timeout (or
		// config.payments.pendingMaxAgeMs): when the PENDING payment expires and, with a timeout of
		// its own, when its hosted checkout link expires. Both null on payments that never were
		// PENDING and on payments made before these fields existed.
		sessionTimeoutSec: { type: Number, default: null },
		pendingExpiresAt: { type: Date, default: null },
		// Last time payment.sweep_stuck asked the acquirer about this expired PENDING payment.
		pendingCheckedAt: { type: Date, default: null },
		// The merchant's acquirer account the payment was made with: { credentialId, fingerprint }
		// (the attempt that carries the payment; follow-up calls compare it with the current one).
		acquirerAccount: acquirerAccountField(),
		// The acquirer's last answer as the gateway status mapping read it (docs/CONTRACT.md 8.6):
		// its raw code, the platform status code it maps to (null: no mapping), that code's message
		// for merchants, and the acquirer's own text. Written without a version bump.
		acquirerCode: { type: String, default: null },
		statusCode: { type: String, default: null }, // StatusCode.code
		statusMessage: { type: String, default: null }, // StatusCode.message
		supplierMessage: { type: String, default: null },
		authorizedAt: { type: Date, default: null },
		// Last time payment.sweep_authorized asked the acquirer about this AUTHORIZED payment.
		authorizationCheckedAt: { type: Date, default: null },
		capturedAt: { type: Date, default: null },
		failedAt: { type: Date, default: null },
		cancelledAt: { type: Date, default: null },
		refundedAt: { type: Date, default: null },
		version: { type: Number, default: 0 }, // $inc on every state change
	},
	baseOptions('payments')
);

// Merchant transaction list, newest first (the default panel and API listing).
paymentSchema.index({ merchantId: 1, createdAt: -1 });
// The same list filtered by status.
paymentSchema.index({ merchantId: 1, status: 1, createdAt: -1 });
// Lookup by the merchant's own order reference.
paymentSchema.index({ merchantId: 1, orderId: 1 }, { partialFilterExpression: { orderId: { $type: 'string' } } });
// Finding the payment an Idempotency-Key already created. Not unique: a key can be used again after
// config.idempotency.ttlMs.
paymentSchema.index(
	{ merchantId: 1, idempotencyKey: 1 },
	{ partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
// Velocity period totals: a merchant's payments in one currency inside a time window.
paymentSchema.index({ merchantId: 1, currency: 1, createdAt: 1 });
// Platform-wide list for admins and dashboard time ranges.
paymentSchema.index({ createdAt: -1 });
// Gateway analytics.
paymentSchema.index({ gatewayCode: 1, createdAt: -1 });
// Resolving a gateway callback / status poll to its payment.
paymentSchema.index({ gatewayRef: 1 }, { partialFilterExpression: { gatewayRef: { $type: 'string' } } });
// Sweeps: payments stuck in CREATED / PENDING for too long.
paymentSchema.index({ status: 1, updatedAt: 1 });
// payment.sweep_stuck: PENDING payments past their own pendingExpiresAt, least recently checked first.
paymentSchema.index({ status: 1, pendingCheckedAt: 1, pendingExpiresAt: 1 });

module.exports = defineModel('Payment', paymentSchema, 'payments');
