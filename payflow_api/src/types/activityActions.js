/** ActivityLog.action values. Every mutating panel action writes one entry (recordActivity). */
const ActivityActions = Object.freeze({
	// No longer written (self-service sign-up was removed). Kept so the activity-log action filter still accepts historical entries.
	AUTH_REGISTERED: 'auth.registered',
	AUTH_LOGIN: 'auth.login',
	AUTH_LOGIN_FAILED: 'auth.login_failed',
	AUTH_LOGOUT: 'auth.logout',
	AUTH_PASSWORD_CHANGED: 'auth.password_changed',

	MERCHANT_CREATED: 'merchant.created',
	MERCHANT_UPDATED: 'merchant.updated',
	MERCHANT_STATUS_CHANGED: 'merchant.status_changed',
	MERCHANT_SETTINGS_UPDATED: 'merchant.settings_updated',
	MERCHANT_CREDENTIALS_REGENERATED: 'merchant.credentials_regenerated',
	// A merchant's acquirer credentials (metadata { gatewayCode, changedFields }; never a value).
	MERCHANT_GATEWAY_CREDENTIALS_UPDATED: 'merchant.gateway_credentials_updated',
	MERCHANT_GATEWAY_CREDENTIALS_STATUS_CHANGED: 'merchant.gateway_credentials_status_changed',
	MERCHANT_GATEWAY_CREDENTIALS_REMOVED: 'merchant.gateway_credentials_removed',

	USER_CREATED: 'user.created',
	USER_UPDATED: 'user.updated',
	USER_DISABLED: 'user.disabled',
	USER_DELETED: 'user.deleted',

	// No longer written (the /core/api-keys module was replaced by the merchant credentials). Kept so the activity-log action filter still accepts historical entries.
	API_KEY_CREATED: 'api_key.created',
	API_KEY_ROTATED: 'api_key.rotated',
	API_KEY_REVOKED: 'api_key.revoked',

	GATEWAY_UPDATED: 'gateway.updated',
	GATEWAY_TRANSACTIONS_SYNCED: 'gateway.transactions_synced',
	GATEWAY_CIRCUIT_RESET: 'gateway.circuit_reset',
	GATEWAY_HEALTH_CHECKED: 'gateway.health_checked',

	ROUTING_RULE_CREATED: 'routing_rule.created',
	ROUTING_RULE_UPDATED: 'routing_rule.updated',
	ROUTING_RULE_DELETED: 'routing_rule.deleted',

	PAYMENT_CREATED: 'payment.created',
	PAYMENT_CAPTURED: 'payment.captured',
	PAYMENT_CANCELLED: 'payment.cancelled',
	PAYMENT_SYNCED: 'payment.synced',
	REFUND_CREATED: 'refund.created',

	WEBHOOK_ENDPOINT_CREATED: 'webhook_endpoint.created',
	WEBHOOK_ENDPOINT_UPDATED: 'webhook_endpoint.updated',
	WEBHOOK_ENDPOINT_DELETED: 'webhook_endpoint.deleted',
	WEBHOOK_ENDPOINT_SECRET_ROTATED: 'webhook_endpoint.secret_rotated',
	WEBHOOK_DELIVERY_REPLAYED: 'webhook_delivery.replayed',
	WEBHOOK_TEST_SENT: 'webhook_endpoint.test_sent',

	SETTLEMENT_GENERATED: 'settlement.generated',
	RECONCILIATION_STARTED: 'reconciliation.started',
	DISCREPANCY_UPDATED: 'discrepancy.updated',
	DISCREPANCY_INJECTED: 'discrepancy.injected',
});

/** ActivityLog.resourceType values. */
const ActivityResourceTypes = Object.freeze({
	USER: 'User',
	MERCHANT: 'Merchant',
	MERCHANT_SETTINGS: 'MerchantSettings',
	MERCHANT_GATEWAY_CREDENTIAL: 'MerchantGatewayCredential',
	API_KEY: 'ApiKey',
	GATEWAY: 'Gateway',
	ROUTING_RULE: 'RoutingRule',
	PAYMENT: 'Payment',
	REFUND: 'Refund',
	WEBHOOK_ENDPOINT: 'WebhookEndpoint',
	WEBHOOK_DELIVERY: 'WebhookDelivery',
	SETTLEMENT: 'Settlement',
	RECONCILIATION_REPORT: 'ReconciliationReport',
	DISCREPANCY: 'Discrepancy',
});

module.exports = { ActivityActions, ActivityResourceTypes };
