const { ApiKeyStatus } = require('../../types/roles.js');
const { baseOptions, secretBoxSchema, idField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * The merchant secret: the credential of the merchant server API, sent with the MID in
 * `X-Merchant-Id` + `X-Merchant-Secret`. Stored as a SHA-256 (authentication) and as an
 * encrypted copy (viewing in the panel), never in plain text. A merchant has at most one ACTIVE key
 * (unique partial index below); REVOKED ones are historical.
 */
const apiKeySchema = new Schema(
	{
		_id: idField('apiKey'),
		merchantId: { type: String, required: true },
		name: { type: String, required: true, trim: true, maxlength: 80 },
		keyHash: { type: String, required: true, select: false }, // sha256 hex of the secret
		// AES-256-GCM copy of the secret (shared/utils/merchantSecretBox.js). null = issued before the
		// copy existed: stored at the merchant's next successful API call.
		sealedSecret: { type: secretBoxSchema, default: null, select: false },
		prefix: { type: String, required: true }, // first 12 characters
		last4: { type: String, required: true },
		status: { type: String, default: ApiKeyStatus.ACTIVE }, // ApiKeyStatus
		expiresAt: { type: Date, default: null }, // the key stops working after this (null = never)
		lastUsedAt: { type: Date, default: null }, // stamped at most once a minute
		createdBy: { type: String, default: null }, // user id
		revokedBy: { type: String, default: null }, // user id
		revokedAt: { type: Date, default: null },
		rotatedFromId: { type: String, default: null }, // historical: keys rotated by the removed /core/api-keys
	},
	baseOptions('api_keys', { hidden: ['keyHash', 'sealedSecret'] })
);

// Authentication of every merchant API request: exact lookup by hash.
apiKeySchema.index({ keyHash: 1 }, { unique: true });
// "The secret of this merchant" (credentials page).
apiKeySchema.index({ merchantId: 1, status: 1, createdAt: -1 });
// One active secret per merchant, enforced by the database.
apiKeySchema.index(
	{ merchantId: 1 },
	{ unique: true, name: 'merchantId_active_unique', partialFilterExpression: { status: ApiKeyStatus.ACTIVE } }
);

module.exports = defineModel('ApiKey', apiKeySchema, 'api_keys');
