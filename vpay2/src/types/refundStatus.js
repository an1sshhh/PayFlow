/** Refund lifecycle: PENDING -> PROCESSED | FAILED (both terminal). */
const RefundStatus = Object.freeze({
	PENDING: 'PENDING',
	PROCESSED: 'PROCESSED',
	FAILED: 'FAILED',
});

const TerminalRefundStatuses = Object.freeze([RefundStatus.PROCESSED, RefundStatus.FAILED]);

module.exports = { RefundStatus, TerminalRefundStatuses };
