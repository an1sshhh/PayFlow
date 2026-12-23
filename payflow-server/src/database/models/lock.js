const { baseOptions, defineModel, Schema } = require('../modelHelpers.js');

/**
 * A distributed lease lock. `_id` IS the lock key. Infrastructure of src/shared/lock - use the
 * lock manager, not this model.
 */
const lockSchema = new Schema(
	{
		_id: { type: String, required: true }, // lock key, e.g. payment:pay_x
		owner: { type: String, default: null }, // random token of the current holder; null = free
		fencingToken: { type: Number, default: 0 }, // strictly increasing per key
		acquiredAt: { type: Date, default: null },
		expiresAt: { type: Date, required: true }, // lease expiry (database clock)
	},
	baseOptions('locks', { timestamps: false })
);

// Garbage collection only: lock documents are removed an hour after their lease ended.
// Correctness never depends on it - acquire() compares expiresAt with the database clock itself.
lockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });

module.exports = defineModel('Lock', lockSchema, 'locks');
