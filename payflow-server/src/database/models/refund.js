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
		idempotencyKey: { type: String, default: null },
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
// Reconciliation: refunds of a gateway in a period.
refundSchema.index({ gatewayCode: 1, createdAt: -1 });
// Resolving a gateway refund callback.
refundSchema.index({ gatewayRefundRef: 1 }, { partialFilterExpression: { gatewayRefundRef: { $type: 'string' } } });
// Sweeps: refunds stuck in PENDING.
refundSchema.index({ status: 1, updatedAt: 1 });

module.exports = defineModel('Refund', refundSchema, 'refunds');
