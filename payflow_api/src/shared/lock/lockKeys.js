/**
 * Lock key builders. One key per resource whose mutations must be serialized.
 *
 *   await lockManager.withLock(lockKey.payment(paymentId), async () => { ... });
 */
const lockKey = Object.freeze({
	payment: (paymentId) => `payment:${paymentId}`,
	refund: (refundId) => `refund:${refundId}`,
	settlement: (gatewayCode) => `settlement:${gatewayCode}`,
	reconciliation: (gatewayCode) => `reconciliation:${gatewayCode}`,
	gatewayProbe: (gatewayCode) => `gateway-probe:${gatewayCode}`,
	webhookDelivery: (deliveryId) => `webhook-delivery:${deliveryId}`,
	merchantSettings: (merchantId) => `merchant-settings:${merchantId}`,
});

module.exports = { lockKey };
