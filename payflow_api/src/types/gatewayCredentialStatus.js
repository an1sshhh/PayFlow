/** Status of a merchant's stored credentials for one gateway (MerchantGatewayCredential.status). */
const GatewayCredentialStatus = Object.freeze({
	ACTIVE: 'ACTIVE', // the merchant's calls through this gateway use these credentials
	DISABLED: 'DISABLED', // kept but unused: the merchant cannot use this gateway
});

module.exports = { GatewayCredentialStatus };
