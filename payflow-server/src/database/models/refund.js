const { RefundStatus } = require('../../types/refundStatus.js');
const {
	baseOptions,
	SUB,
	idField,
	moneyField,
	acquirerAccountField,
	defineModel,
	Schema,
} = require('../modelHelpers.js');

const failureSchema = new Schema(
	{
		code: { type: String, required: true }, // GatewayErrorCode
		message: { type: String, default: '' },
		retryable: { type: Boolean, default: false },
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

/** A full or partial refund of a captured payment. */
const refundSchema = new Schema(
	{
		_id: idField('refund'),
		paymentId: { type: String, required: true },
		merchantId: { type: String, required: true },
		gatewayCode: { type: String, required: true },
		gatewayRef: { type: String, required: true }, // the parent payment's gateway id
		gatewayRefundRef: { type: String, default: null }, // the gateway's refund id
		amount: moneyField({ required: true, min: 1 }),
		currency: { type: String, required: true },
		status: { type: String, default: RefundStatus.PENDING }, // RefundStatus
		reason: { type: String, default: null, maxlength: 500 },
		metadata: { type: Schema.Types.Mixed, default: () => ({}) },
		failure: { type: failureSchema, default: null },
		merchantRefundId: { type: String, default: null }, // the merchant's own reference, unique per merchant
		idempotencyKey: { type: String, default: null },
		// SHA-256 of what was asked for: tells a repeated request from a reused key. Internal.
		requestHash: { type: String, default: null, select: false },
		createdBy: { type: actorSchema, required: true },
		simulate: { type: Schema.Types.Mixed, default: null }, // SimulateHint as supplied
		// The merchant's acquirer account the refund was sent with ({ credentialId, fingerprint }).
		acquirerAccount: acquirerAccountField(),
		// The acquirer's last answer through the gateway status mapping (as on Payment).
		acquirerCode: { type: String, default: null },
		statusCode: { type: String, default: null }, // StatusCode.code
		statusMessage: { type: String, default: null }, // StatusCode.message
		supplierMessage: { type: String, default: null },
		processedAt: { type: Date, default: null },
		failedAt: { type: Date, default: null },
		version: { type: Number, default: 0 },
	},
	baseOptions('refunds')
);

// Refunds of one payment.
refundSchema.index({ paymentId: 1, createdAt: -1 });
// Merchant refund list, newest first, optionally by status.
refundSchema.index({ merchantId: 1, createdAt: -1 });
refundSchema.index({ merchantId: 1, status: 1, createdAt: -1 });
// Platform-wide list for admins.
refundSchema.index({ createdAt: -1 });
// The merchant's own refund reference.
refundSchema.index(
	{ merchantId: 1, merchantRefundId: 1 },
	{ unique: true, partialFilterExpression: { merchantRefundId: { $type: 'string' } } }
);
// One refund per payment and Idempotency-Key. Refunds without a requestHash (older versions) are
// left out: a duplicate among them would otherwise stop the index build, and with it the boot.
refundSchema.index(
	{ paymentId: 1, idempotencyKey: 1 },
	{
		unique: true,
		partialFilterExpression: { idempotencyKey: { $type: 'string' }, requestHash: { $type: 'string' } },
	}
);
// Resolving a gateway refund callback.
refundSchema.index({ gatewayRefundRef: 1 }, { partialFilterExpression: { gatewayRefundRef: { $type: 'string' } } });
// Sweeps: refunds stuck in PENDING.
refundSchema.index({ status: 1, updatedAt: 1 });

module.exports = defineModel('Refund', refundSchema, 'refunds');
