const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

const IdempotencyState = Object.freeze({
	IN_PROGRESS: 'IN_PROGRESS',
	COMPLETED: 'COMPLETED',
});

/** Internal to src/middleware/idempotency.js: one record per (scope, Idempotency-Key). */
const idempotencyKeySchema = new Schema(
	{
		_id: idField('idempotencyKey'),
		scope: { type: String, required: true }, // merchant id
		key: { type: String, required: true }, // the Idempotency-Key header
		endpoint: { type: String, required: true }, // `POST /api/v1/payments`
		requestHash: { type: String, required: true }, // sha256 of method + path + canonical body
		state: { type: String, default: IdempotencyState.IN_PROGRESS },
		lockToken: { type: String, default: null }, // owner of the in-progress request
		lockExpiresAt: { type: Date, default: null }, // crash recovery: the key can be taken over after this
		responseStatus: { type: Number, default: null },
		responseBody: { type: Schema.Types.Mixed, default: null },
		completedAt: { type: Date, default: null },
		expiresAt: { type: Date, required: true },
	},
	baseOptions('idempotency_keys')
);

// THE race guard: of N simultaneous first requests with one key exactly one insert succeeds.
idempotencyKeySchema.index({ scope: 1, key: 1 }, { unique: true });
// Keys are forgotten after config.idempotency.ttlMs (24 h).
idempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const IdempotencyKey = defineModel('IdempotencyKey', idempotencyKeySchema, 'idempotency_keys');

module.exports = IdempotencyKey;
module.exports.IdempotencyState = IdempotencyState;
