/**
 * Lock key builders. One key per resource whose mutations must be serialized.
 *
 *   await lockManager.withLock(lockKey.payment(paymentId), async () => { ... });
 */
const lockKey = Object.freeze({
	payment: (paymentId) => `payment:${paymentId}`,
	// The lookup of a payment by its Idempotency-Key and the insert of a new one are one step.
	paymentIdempotency: (merchantId, idempotencyKey) => `payment-idempotency:${merchantId}:${idempotencyKey}`,
	refund: (refundId) => `refund:${refundId}`,
	settlement: (gatewayCode) => `settlement:${gatewayCode}`,
	gatewayProbe: (gatewayCode) => `gateway-probe:${gatewayCode}`,
	webhookDelivery: (deliveryId) => `webhook-delivery:${deliveryId}`,
	merchantSettings: (merchantId) => `merchant-settings:${merchantId}`,
	// A merchant's risk settings writes (monitoring rules, velocity limits).
	merchantRiskSettings: (merchantId) => `merchant-risk-settings:${merchantId}`,
	// The velocity limit check of a new payment and its insert are one step per merchant (two
	// parallel payments can never both pass a limit). Taken only while the merchant's limits apply.
	merchantVelocity: (merchantId) => `merchant-velocity:${merchantId}`,
	// Status code renames and gateway status mapping writes (a mapping must never point at a code that was just renamed).
	statusCodes: () => 'status-codes',
	// Payment-method master code renames and the writes that reference master codes (gateway services,
	// merchant payment methods): a stored list must never point at a code that was just renamed.
	paymentMethods: () => 'payment-methods',
	// BIN range writes (create, update, CSV upload): the overlap check and the write are one step.
	binRanges: () => 'bin-ranges',
});

module.exports = { lockKey };
