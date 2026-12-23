const { PaymentStatus } = require('./paymentStatus.js');
const { RefundStatus } = require('./refundStatus.js');

/**
 * What a status code's `abbreviation` may be: a payment or refund status. At runtime the gateway
 * status mapping turns an acquirer's raw code into a status code, and its abbreviation is the
 * status the payment / refund moves to (docs/CONTRACT.md 8.6).
 */
const MappableStatuses = Object.freeze([...new Set([...Object.values(PaymentStatus), ...Object.values(RefundStatus)])]);

/**
 * Codes of the default status codes seeded at boot: one per mappable status, named after it
 * (code CAPTURED, abbreviation CAPTURED). Default gateway mappings point at these.
 */
const DefaultStatusCode = Object.freeze(Object.fromEntries(MappableStatuses.map((status) => [status, status])));

/** How one acquirer answer went through the status mapping (PaymentEvent.data.resolution). */
const StatusMappingResolution = Object.freeze({
	// The mapped status is what the acquirer client concluded itself.
	MATCHED: 'MATCHED',
	// The mapped status differs and was applied instead (an allowed transition with an existing path).
	OVERRIDDEN: 'OVERRIDDEN',
	// The mapped status differs and cannot be applied from the current state: the client's outcome stands.
	NOT_APPLIED: 'NOT_APPLIED',
	// No mapping row, or its status code is unknown or suspended: the client's outcome stands.
	UNMAPPED: 'UNMAPPED',
});

module.exports = { MappableStatuses, DefaultStatusCode, StatusMappingResolution };
