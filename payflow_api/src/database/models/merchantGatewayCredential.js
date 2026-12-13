const { GatewayCredentialStatus } = require('../../types/gatewayCredentialStatus.js');
const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

/** AES-256-GCM box of the secret fields (src/shared/utils/secretBox.js), all base64. */
const secretBoxSchema = new Schema(
	{
		v: { type: Number, required: true }, // master key / format version
		iv: { type: String, required: true },
		tag: { type: String, required: true },
		data: { type: String, required: true },
	},
	SUB
);

/**
 * One merchant's credentials for one gateway (spec §8): each merchant brings its own acquirer
 * account, entered by staff on the merchant page. There is no platform default.
 *
 *  - `publicValues`: the fields the client declares non-secret (Razorpay: `{ keyId }`), plain text.
 *  - `secret`: the JSON of the secret fields, sealed with AAD `${merchantId}|${gatewayCode}` so a
 *    box copied onto another merchant or gateway does not open. Never selected unless asked for
 *    (`select: false`) and never in toJSON.
 *  - `hints`: one key per stored secret field: its last 4 characters for the panel (`•••• last4`),
 *    or null when the secret is shorter than the service's HINT_MIN_SECRET_LENGTH (12).
 */
const merchantGatewayCredentialSchema = new Schema(
	{
		_id: idField('merchantGatewayCredential'),
		merchantId: { type: String, required: true },
		gatewayCode: { type: String, required: true, lowercase: true, trim: true },
		status: { type: String, default: GatewayCredentialStatus.ACTIVE }, // GatewayCredentialStatus
		publicValues: { type: Schema.Types.Mixed, default: () => ({}) },
		secret: { type: secretBoxSchema, required: true, select: false },
		hints: { type: Schema.Types.Mixed, default: () => ({}) },
		verifiedAt: { type: Date, default: null }, // last time the gateway accepted these credentials
		updatedBy: { type: String, default: null }, // user id
	},
	baseOptions('merchant_gateway_credentials', { hidden: ['secret'] })
);

// One record per merchant and gateway; also the lookup of every gateway call.
merchantGatewayCredentialSchema.index({ merchantId: 1, gatewayCode: 1 }, { unique: true });
// "Merchants with ACTIVE credentials for this gateway" (health probe, reconciliation sync, counts).
merchantGatewayCredentialSchema.index({ gatewayCode: 1, status: 1, verifiedAt: -1 });

module.exports = defineModel(
	'MerchantGatewayCredential',
	merchantGatewayCredentialSchema,
	'merchant_gateway_credentials'
);
