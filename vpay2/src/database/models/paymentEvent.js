const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

const actorSchema = new Schema(
	{
		type: { type: String, required: true }, // ActorType
		id: { type: String, required: true },
	},
	SUB
);

/** Append-only timeline of a payment. Never updated, never deleted. */
const paymentEventSchema = new Schema(
	{
		_id: idField('paymentEvent'),
		paymentId: { type: String, required: true },
		merchantId: { type: String, required: true },
		type: { type: String, required: true }, // StepStatus (PaymentEventTypes)
		fromStatus: { type: String, default: null }, // PaymentStatus
		toStatus: { type: String, default: null }, // PaymentStatus
		gatewayCode: { type: String, default: null },
		attemptId: { type: String, default: null },
		refundId: { type: String, default: null },
		message: { type: String, default: '' }, // one human readable line
		data: { type: Schema.Types.Mixed, default: () => ({}) }, // event specific details
		actor: { type: actorSchema, required: true },
	},
	baseOptions('payment_events', { timestamps: { createdAt: true, updatedAt: false } })
);

// The timeline of one payment in chronological order.
paymentEventSchema.index({ paymentId: 1, createdAt: 1, _id: 1 });

module.exports = defineModel('PaymentEvent', paymentEventSchema, 'payment_events');
