const CacheKey = Object.freeze({
	RISK_DATA: 'riskData',
	EXCHANGE_RATES: 'exchangeRates',
	SECURITY_CONFIG: 'securityConfig', // New key for security configuration
	ORDER_DETAILS_BY_ID: 'orderDetailsById',
	ACQUIRER_STATUS_MAPPING_BY_ID: 'acquirerStatusMappingById',
	DB_STATUS_CODE_BY_CODE: 'dbStatusCodeByCode',
});

module.exports = {
	CacheKey,
};
