const MerchantGatewayCredential = require('../../database/models/merchantGatewayCredential.js');
const { MAX_FIELDS } = require('../../schema/acquirers.js');

function credentialFields(client, gateway) {
	if (!client) return [];
	const builtIn = client.constructor.credentialFields ?? [];
	const custom = (gateway?.extraCredentialFields ?? []).map((field) => ({
		...field,
		custom: true,
		...(field.key === 'apiBaseUrl'
			? { options: client.constructor.approvedBaseUrls.map((value) => ({ value, label: value })) }
			: {}),
	}));
	return [...builtIn, ...custom];
}

async function fieldError(client, gateway, fields) {
	if (!client?.usesMerchantCredentials) return 'This integration does not support merchant credentials';
	const builtIn = client.constructor.credentialFields;
	if (builtIn.length + fields.length > MAX_FIELDS)
		return 'An acquirer can have at most 20 credential fields including built-in fields';
	const keys = new Set(builtIn.map((field) => field.key.toLowerCase()));
	for (const field of fields) {
		const key = field.key.toLowerCase();
		if (keys.has(key)) return 'Each field key must be unique, including built-in keys';
		keys.add(key);
		if (key === 'apibaseurl' && (field.key !== 'apiBaseUrl' || field.secret || !client.constructor.approvedBaseUrls))
			return 'apiBaseUrl is reserved for the approved payment endpoint';
	}
	const removed = (gateway.extraCredentialFields ?? []).filter(
		(old) => !fields.some((field) => field.key === old.key && field.secret === old.secret)
	);
	if (removed.length) {
		const used = await MerchantGatewayCredential.exists({
			gatewayCode: gateway.code,
			$or: removed.map((field) => ({ [(field.secret ? 'hints.' : 'publicValues.') + field.key]: { $exists: true } })),
		});
		if (used) return 'A merchant is using this field. Keep its key and secret setting unchanged.';
	}
	return null;
}

module.exports = { credentialFields, fieldError };
