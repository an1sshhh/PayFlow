const { ApiKeyStatus } = require('../../types/roles.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * The merchant secret: the credential of the merchant server API, sent with the MID in
 * `X-Merchant-Id` + `X-Merchant-Secret`. Only the SHA-256 of the secret is stored. A merchant has
 * at most one ACTIVE key (unique partial index below); regenerating revokes the old one.
 */
const apiKeySchema = new Schema(
	{
		_id: idField('apiKey'),
		merchantId: { type: String, required: true },
		name: { type: String, required: true, trim: true, maxlength: 80 },
		keyHash: { type: String, required: true, select: false }, // sha256 hex of the secret
		prefix: { type: String, required: true }, // first 12 characters, shown in the panel
		last4: { type: String, required: true },
		status: { type: String, default: ApiKeyStatus.ACTIVE }, // ApiKeyStatus
		expiresAt: { type: Date, default: null }, // the key stops working after this (null = never)
		lastUsedAt: { type: Date, default: null }, // stamped at most once a minute
		createdBy: { type: String, default: null }, // user id
		revokedBy: { type: String, default: null }, // user id
		revokedAt: { type: Date, default: null },
		rotatedFromId: { type: String, default: null }, // historical: keys rotated by the removed /core/api-keys
	},
	baseOptions('api_keys', { hidden: ['keyHash'] })
);

// Authentication of every merchant API request: exact lookup by hash.
apiKeySchema.index({ keyHash: 1 }, { unique: true });
// "The secret of this merchant" (credentials page) and the revocation on regenerate.
apiKeySchema.index({ merchantId: 1, status: 1, createdAt: -1 });
// One active secret per merchant, enforced by the database: two concurrent regenerations (or a
// regeneration racing the merchant's creation) cannot both commit an ACTIVE key.
apiKeySchema.index(
	{ merchantId: 1 },
	{ unique: true, name: 'merchantId_active_unique', partialFilterExpression: { status: ApiKeyStatus.ACTIVE } }
);

module.exports = defineModel('ApiKey', apiKeySchema, 'api_keys');
