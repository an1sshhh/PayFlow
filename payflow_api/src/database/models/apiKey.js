const { ApiKeyStatus } = require('../../types/roles.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** A merchant server credential. Only the SHA-256 of the secret is stored. */
const apiKeySchema = new Schema(
	{
		_id: idField('apiKey'),
		merchantId: { type: String, required: true },
		name: { type: String, required: true, trim: true, maxlength: 80 },
		keyHash: { type: String, required: true, select: false }, // sha256 hex of the secret
		prefix: { type: String, required: true }, // first 12 characters, shown in the panel
		last4: { type: String, required: true },
		status: { type: String, default: ApiKeyStatus.ACTIVE }, // ApiKeyStatus
		expiresAt: { type: Date, default: null }, // the key stops working after this (rotation grace)
		lastUsedAt: { type: Date, default: null }, // stamped at most once a minute
		createdBy: { type: String, default: null }, // user id
		revokedBy: { type: String, default: null }, // user id
		revokedAt: { type: Date, default: null },
		rotatedFromId: { type: String, default: null }, // on the new key of a rotation
	},
	baseOptions('api_keys', { hidden: ['keyHash'] })
);

// Authentication of every merchant API request: exact lookup by hash.
apiKeySchema.index({ keyHash: 1 }, { unique: true });
// "API keys of this merchant" list and the active-key limit check.
apiKeySchema.index({ merchantId: 1, status: 1, createdAt: -1 });

module.exports = defineModel('ApiKey', apiKeySchema, 'api_keys');
