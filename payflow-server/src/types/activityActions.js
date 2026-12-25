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
	// Staff viewed the merchant secret in the panel (metadata { apiKeyId }; never the secret).
	MERCHANT_SECRET_VIEWED: 'merchant.secret_viewed',
	// No longer written (the merchant secret cannot be regenerated any more). Kept so the activity-log action filter still accepts historical entries.
	MERCHANT_CREDENTIALS_REGENERATED: 'merchant.credentials_regenerated',
	// The merchant's acquirer list was saved (resource Merchant; changes: before / after of
	// { paymentsEnabled, acquirers } without secrets; metadata { saved, removed, changedFields }).
	MERCHANT_ACQUIRERS_UPDATED: 'merchant.acquirers_updated',
	// The merchant's payment methods (Bank Services); resource MerchantSettings, changes before / after.
	MERCHANT_PAYMENT_METHODS_UPDATED: 'merchant.payment_methods_updated',
	// The merchant's risk controls (resource MerchantRiskSettings; changes before / after of the
	// whole monitoringRules / velocityLimits object).
	MERCHANT_MONITORING_RULES_UPDATED: 'merchant.monitoring_rules_updated',
	MERCHANT_VELOCITY_LIMITS_UPDATED: 'merchant.velocity_limits_updated',
	// Historical only (written by the retired gateway-credentials endpoints; kept so old entries
	// stay filterable): metadata { gatewayCode, changedFields }; never a value.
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

	// A credentials-only acquirer created at runtime (changes.after: the row's definition - field
	// definitions only, never a credential value).
	GATEWAY_CREATED: 'gateway.created',
	GATEWAY_UPDATED: 'gateway.updated',
	GATEWAY_CIRCUIT_RESET: 'gateway.circuit_reset',
	GATEWAY_HEALTH_CHECKED: 'gateway.health_checked',
	// The acquirer -> platform status code mapping of a gateway (changes: { before: { mappingCount }, after: { mappingCount } }).
	GATEWAY_STATUS_MAPPING_UPDATED: 'gateway.status_mapping_updated',
	// The services of a gateway (methods on / off, bank and wallet overrides); changes: before / after
	// { supportedMethods, banks: { stored, selected }, wallets: { stored, selected } }.
	GATEWAY_SERVICES_UPDATED: 'gateway.services_updated',

	STATUS_CODE_CREATED: 'status_code.created',
	STATUS_CODE_UPDATED: 'status_code.updated',

	// Payment-method masters (cards, UPI apps, banks, wallets) and their logos; BIN ranges.
	PAYMENT_METHOD_CREATED: 'payment_method.created',
	PAYMENT_METHOD_UPDATED: 'payment_method.updated',
	PAYMENT_METHOD_LOGO_UPDATED: 'payment_method.logo_updated',
	PAYMENT_METHOD_LOGO_REMOVED: 'payment_method.logo_removed',
	BIN_RANGE_CREATED: 'bin_range.created',
	BIN_RANGE_UPDATED: 'bin_range.updated',
	BIN_RANGE_DELETED: 'bin_range.deleted',
	// A CSV upload (metadata { created, total }; one entry for the whole file).
	BIN_RANGES_UPLOADED: 'bin_range.uploaded',

	ROUTING_RULE_CREATED: 'routing_rule.created',
	ROUTING_RULE_UPDATED: 'routing_rule.updated',
	ROUTING_RULE_DELETED: 'routing_rule.deleted',

	PAYMENT_CREATED: 'payment.created',
	PAYMENT_CAPTURED: 'payment.captured',
	PAYMENT_CANCELLED: 'payment.cancelled',
	PAYMENT_SYNCED: 'payment.synced',
	// A staff user closed a stuck payment (metadata { fromStatus, toStatus, note, notifyMerchant }).
	PAYMENT_STATUS_CHANGED: 'payment.status_changed',
	REFUND_CREATED: 'refund.created',
	CHARGEBACK_CREATED: 'chargeback.created',
	CHARGEBACK_RESOLVED: 'chargeback.resolved',
	// Warnings written by the payment flow (actor: the gateway or the system): an acquirer answer
	// whose raw code has no usable status mapping; the acquirer client's own outcome was kept
	// (metadata { gatewayCode, acquirerCode, keptStatus, operation }).
	PAYMENT_STATUS_MAPPING_FAILED: 'payment.status_mapping_failed',
	REFUND_STATUS_MAPPING_FAILED: 'refund.status_mapping_failed',
	// The method the customer paid with on the acquirer's page differs from the payment's declared
	// method or lies outside the methods the hosted checkout allowed; the outcome was kept
	// (metadata { gatewayCode, declaredMethod, paidMethod, reasons, allowedMethods }).
	PAYMENT_PAID_METHOD_MISMATCH: 'payment.paid_method_mismatch',
	// A new payment reached one or more of the merchant's velocity thresholds (a warning; the
	// payment went on). metadata { amount, currency, method, thresholds }.
	PAYMENT_VELOCITY_THRESHOLD_REACHED: 'payment.velocity_threshold_reached',

	WEBHOOK_ENDPOINT_CREATED: 'webhook_endpoint.created',
	WEBHOOK_ENDPOINT_UPDATED: 'webhook_endpoint.updated',
	WEBHOOK_ENDPOINT_DELETED: 'webhook_endpoint.deleted',
	WEBHOOK_DELIVERY_REPLAYED: 'webhook_delivery.replayed',
	WEBHOOK_TEST_SENT: 'webhook_endpoint.test_sent',

	SETTLEMENT_GENERATED: 'settlement.generated',

	// No longer written: kept so that stored entries can still be filtered.
	GATEWAY_TRANSACTIONS_SYNCED: 'gateway.transactions_synced',
	RECONCILIATION_STARTED: 'reconciliation.started',
	DISCREPANCY_UPDATED: 'discrepancy.updated',
	DISCREPANCY_INJECTED: 'discrepancy.injected',
});

/** ActivityLog.resourceType values. */
const ActivityResourceTypes = Object.freeze({
	USER: 'User',
	MERCHANT: 'Merchant',
	MERCHANT_SETTINGS: 'MerchantSettings',
	MERCHANT_RISK_SETTINGS: 'MerchantRiskSettings',
	MERCHANT_GATEWAY_CREDENTIAL: 'MerchantGatewayCredential',
	API_KEY: 'ApiKey',
	GATEWAY: 'Gateway',
	ROUTING_RULE: 'RoutingRule',
	STATUS_CODE: 'StatusCode',
	PAYMENT_METHOD: 'PaymentMethod',
	BIN_RANGE: 'BinRange',
	PAYMENT: 'Payment',
	REFUND: 'Refund',
	CHARGEBACK: 'Chargeback',
	WEBHOOK_ENDPOINT: 'WebhookEndpoint',
	WEBHOOK_DELIVERY: 'WebhookDelivery',
	SETTLEMENT: 'Settlement',
	// No longer written: kept so that stored entries can still be filtered.
	RECONCILIATION_REPORT: 'ReconciliationReport',
	DISCREPANCY: 'Discrepancy',
});

module.exports = { ActivityActions, ActivityResourceTypes };
