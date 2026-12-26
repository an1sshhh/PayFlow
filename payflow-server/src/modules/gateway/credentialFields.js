const MerchantGatewayCredential = require('../../database/models/merchantGatewayCredential.js');

function credentialFields(client, gateway) {
	if (!client?.usesMerchantCredentials) return [];
	return (gateway?.extraCredentialFields ?? []).map((field) => ({
		...field,
		// An older definition may have marked a secret as public. Never expose it in the form.
		...(client.constructor.secretCredentialFields.includes(field.key) ? { secret: true } : {}),
		...(field.key === 'apiBaseUrl'
			? { options: client.constructor.approvedBaseUrls.map((value) => ({ value, label: value })) }
			: {}),
	}));
}

async function fieldError(client, gateway, fields) {
	if (!client?.usesMerchantCredentials) return 'This integration does not support merchant credentials';
	const keys = new Set();
	for (const field of fields) {
		const key = field.key.toLowerCase();
		if (keys.has(key)) return 'Each field key must be unique';
		keys.add(key);
		if (
			key === 'apibaseurl' &&
			(field.key !== 'apiBaseUrl' || field.secret || client.constructor.approvedBaseUrls.length === 0)
		)
			return 'apiBaseUrl is reserved for the approved payment endpoint';
	}
	const policyError = client.constructor.checkCredentialFields(fields);
	if (policyError) return policyError;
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
	const changed = fields.filter((field) => !gateway.extraCredentialFields?.some((old) => old.key === field.key));
	if (changed.length) {
		const conflict = await MerchantGatewayCredential.exists({
			gatewayCode: gateway.code,
			$or: changed.map((field) => ({ [(field.secret ? 'publicValues.' : 'hints.') + field.key]: { $exists: true } })),
		});
		if (conflict) return 'The field must keep the secrecy of its stored merchant values.';
	}
	return null;
}

module.exports = { credentialFields, fieldError };
