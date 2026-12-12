/**
 * Payment lifecycle statuses. App-defined strings (not Mongoose enums).
 *
 *   CREATED -> PENDING -> AUTHORIZED -> CAPTURED -> PARTIALLY_REFUNDED -> REFUNDED
 *      \          \            \
 *       \          \            +-> CANCELLED (void of an authorization)
 *        \          +-> AUTHORIZED | CAPTURED | FAILED | CANCELLED
 *         +-> AUTHORIZED | CAPTURED | FAILED | CANCELLED
 */
const PaymentStatus = Object.freeze({
	CREATED: 'CREATED',
	PENDING: 'PENDING',
	AUTHORIZED: 'AUTHORIZED',
	CAPTURED: 'CAPTURED',
	FAILED: 'FAILED',
	CANCELLED: 'CANCELLED',
	PARTIALLY_REFUNDED: 'PARTIALLY_REFUNDED',
	REFUNDED: 'REFUNDED',
});

/** Allowed transitions: PaymentTransitions[from] = statuses the payment may move to. */
const PaymentTransitions = Object.freeze({
	[PaymentStatus.CREATED]: Object.freeze([
		PaymentStatus.PENDING,
		PaymentStatus.AUTHORIZED,
		PaymentStatus.CAPTURED,
		PaymentStatus.FAILED,
		PaymentStatus.CANCELLED,
	]),
	[PaymentStatus.PENDING]: Object.freeze([
		PaymentStatus.AUTHORIZED,
		PaymentStatus.CAPTURED,
		PaymentStatus.FAILED,
		PaymentStatus.CANCELLED,
	]),
	[PaymentStatus.AUTHORIZED]: Object.freeze([PaymentStatus.CAPTURED, PaymentStatus.CANCELLED]),
	[PaymentStatus.CAPTURED]: Object.freeze([PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED]),
	[PaymentStatus.PARTIALLY_REFUNDED]: Object.freeze([PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED]),
	[PaymentStatus.FAILED]: Object.freeze([]),
	[PaymentStatus.CANCELLED]: Object.freeze([]),
	[PaymentStatus.REFUNDED]: Object.freeze([]),
});

/** No further transition is possible from these. */
const TerminalPaymentStatuses = Object.freeze([PaymentStatus.FAILED, PaymentStatus.CANCELLED, PaymentStatus.REFUNDED]);

/** Money was captured (refunds are allowed from the first two). */
const CapturedPaymentStatuses = Object.freeze([
	PaymentStatus.CAPTURED,
	PaymentStatus.PARTIALLY_REFUNDED,
	PaymentStatus.REFUNDED,
]);

/** Statuses from which a refund may be created. */
const RefundablePaymentStatuses = Object.freeze([PaymentStatus.CAPTURED, PaymentStatus.PARTIALLY_REFUNDED]);

/**
 * @param {string} from current status
 * @param {string} to   target status
 * @returns {boolean} true when the state machine allows from -> to
 */
function canTransition(from, to) {
	const allowed = PaymentTransitions[from];
	return Array.isArray(allowed) && allowed.includes(to);
}

module.exports = {
	PaymentStatus,
	PaymentTransitions,
	TerminalPaymentStatuses,
	CapturedPaymentStatuses,
	RefundablePaymentStatuses,
	canTransition,
};
