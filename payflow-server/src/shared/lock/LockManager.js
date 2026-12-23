const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { isDuplicateKeyError } = require('../../database/index.js');
const Lock = require('../../database/models/lock.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { StepStatus } = require('../../types/stepStatus.js');
const AppLogger = require('../loggers/AppLogger.js');
const { newId } = require('../utils/ids.js');
const { sleep } = require('../utils/sleep.js');

/**
 * @typedef {object} LockHandle
 * @property {string} key
 * @property {string} owner         random token proving ownership
 * @property {number} fencingToken  strictly increasing per key; pass it along to detect stale holders
 * @property {Date} expiresAt       end of the current lease
 */

/**
 * Distributed lease locks on MongoDB (no Redis).
 *
 * Mutual exclusion - the lock key is the document `_id`, and every state change is ONE atomic
 * document operation that can only succeed on a FREE lock:
 *   - free or expired document -> a conditional findOneAndUpdate takes it over        -> acquired
 *   - no document              -> an insert-only upsert creates it                    -> acquired
 *   - held document            -> the update filter misses and the insert collides
 *                                 with the `_id` unique index (E11000)                -> not acquired
 * So among any number of concurrent acquirers exactly one wins.
 *
 * Expiry - every comparison and every timestamp uses the DATABASE clock (`$$NOW`), so clock skew
 * between app servers cannot make two holders overlap. The TTL index only garbage-collects.
 *
 * Ownership - release() and extend() match on the random owner token, so a holder whose lease
 * expired and was taken over can neither release nor extend the new holder's lock.
 *
 * Fencing - fencingToken = max(previous + 1, database time in ms): strictly increasing per key,
 * even after the lock document was purged.
 */
class MongoLockManager {
	/** @param {{ defaultTtlMs?: number }} [options] */
	constructor(options = {}) {
		this.defaultTtlMs = options.defaultTtlMs ?? config.locks.defaultTtlMs;
	}

	/** @private native collection: the update pipelines below must not be touched by Mongoose casting */
	get collection() {
		return Lock.collection;
	}

	/**
	 * Tries to take the lock, optionally waiting for it.
	 * @param {string} key
	 * @param {{ ttlMs?: number, waitMs?: number, retryDelayMs?: number }} [options]
	 *        ttlMs: lease length (default config.locks.defaultTtlMs); waitMs: how long to keep
	 *        trying when the lock is held (default 0 = fail fast); retryDelayMs: pause between tries
	 * @returns {Promise<LockHandle|null>} null when the lock is held by someone else
	 */
	async acquire(key, options = {}) {
		const ttlMs = options.ttlMs ?? this.defaultTtlMs;
		const waitMs = options.waitMs ?? 0;
		const retryDelayMs = options.retryDelayMs ?? 25;
		const deadline = Date.now() + waitMs;

		for (;;) {
			const handle = await this.tryAcquire(key, ttlMs);
			if (handle) return handle;
			const remaining = deadline - Date.now();
			if (remaining <= 0) return null;
			// Jittered pause so waiters do not retry in lock-step.
			await sleep(Math.min(remaining, retryDelayMs * (0.5 + Math.random())));
		}
	}

	/** @private */
	async tryAcquire(key, ttlMs) {
		if (typeof key !== 'string' || key === '') throw new Error('lock key must be a non-empty string');
		if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('lock ttlMs must be greater than 0');

		const owner = newId('lockOwner');
		const take = [
			{
				$set: {
					owner,
					acquiredAt: '$$NOW',
					expiresAt: { $add: ['$$NOW', ttlMs] },
					fencingToken: { $max: [{ $add: [{ $ifNull: ['$fencingToken', 0] }, 1] }, { $toLong: '$$NOW' }] },
				},
			},
		];

		// Step 1 - the document exists and is free (released, or its lease expired): take it over.
		// Atomic: the filter is re-evaluated under the document lock, so only one taker can match.
		let doc = await this.collection.findOneAndUpdate(
			{ _id: key, $expr: { $or: [{ $lte: ['$expiresAt', '$$NOW'] }, { $eq: ['$owner', null] }] } },
			take,
			{ returnDocument: 'after' }
		);

		// Step 2 - nothing matched: the document does not exist yet, or it is held. Try to CREATE it.
		// This filter never matches an existing document (they all carry a fencingToken), so it is a
		// pure insert: it succeeds for exactly one creator and fails with E11000 when the lock exists.
		if (!doc) {
			try {
				doc = await this.collection.findOneAndUpdate({ _id: key, fencingToken: { $exists: false } }, take, {
					upsert: true,
					returnDocument: 'after',
				});
			} catch (error) {
				if (isDuplicateKeyError(error)) return null;
				throw error;
			}
		}

		if (!doc || doc.owner !== owner) return null;
		return { key, owner, fencingToken: Number(doc.fencingToken), expiresAt: doc.expiresAt };
	}

	/**
	 * Releases the lock if (and only if) the handle still owns it.
	 * @param {LockHandle} handle
	 * @returns {Promise<boolean>} false when the lease had already been lost
	 */
	async release(handle) {
		const result = await this.collection.updateOne({ _id: handle.key, owner: handle.owner }, [
			{ $set: { owner: null, expiresAt: '$$NOW' } },
		]);
		return result.modifiedCount === 1;
	}

	/**
	 * Extends the lease of a lock that is still held by the handle.
	 * @param {LockHandle} handle
	 * @param {number} [ttlMs] new lease length counted from now
	 * @returns {Promise<boolean>} false when the lease had already expired or was taken over
	 */
	async extend(handle, ttlMs) {
		const ttl = ttlMs ?? this.defaultTtlMs;
		const doc = await this.collection.findOneAndUpdate(
			{ _id: handle.key, owner: handle.owner, $expr: { $gt: ['$expiresAt', '$$NOW'] } },
			[{ $set: { expiresAt: { $add: ['$$NOW', ttl] } } }],
			{ returnDocument: 'after' }
		);
		if (!doc) return false;
		handle.expiresAt = doc.expiresAt;
		return true;
	}

	/** @returns {Promise<boolean>} true while somebody holds an unexpired lease on the key */
	async isLocked(key) {
		const count = await this.collection.countDocuments({
			_id: key,
			owner: { $ne: null },
			$expr: { $gt: ['$expiresAt', '$$NOW'] },
		});
		return count > 0;
	}

	/**
	 * Runs `fn` while holding the lock and releases it afterwards (also when `fn` throws).
	 * The lease is extended automatically while `fn` runs, so `ttlMs` only has to cover a crash.
	 *
	 * @template T
	 * @param {string} key
	 * @param {(handle: LockHandle) => Promise<T>} fn
	 * @param {{ ttlMs?: number, waitMs?: number, retryDelayMs?: number, autoExtend?: boolean }} [options]
	 * @returns {Promise<T>}
	 * @throws {ApiError} 409 RESOURCE_LOCKED when the lock could not be taken within `waitMs`
	 */
	async withLock(key, fn, options = {}) {
		const ttlMs = options.ttlMs ?? this.defaultTtlMs;
		const handle = await this.acquire(key, { ...options, ttlMs });
		if (!handle) {
			throw ApiError.conflict(
				'The resource is busy with another operation. Retry shortly.',
				ErrorCodes.RESOURCE_LOCKED,
				{ lockKey: key }
			);
		}

		let timer = null;
		if (options.autoExtend !== false) {
			let extending = false;
			timer = setInterval(
				() => {
					if (extending) return;
					extending = true;
					this.extend(handle, ttlMs)
						.then((extended) => {
							if (!extended && timer) {
								AppLogger.warn({ step: StepStatus.LOCK_LEASE_LOST }, { lockKey: key });
								clearInterval(timer);
								timer = null;
							}
						})
						.catch((error) => AppLogger.warn({ step: StepStatus.LOCK_LEASE_LOST }, { lockKey: key, error }))
						.finally(() => {
							extending = false;
						});
				},
				Math.max(10, Math.floor(ttlMs / 3))
			);
			timer.unref();
		}

		try {
			return await fn(handle);
		} finally {
			if (timer) clearInterval(timer);
			await this.release(handle).catch((error) =>
				AppLogger.warn({ step: StepStatus.LOCK_LEASE_LOST }, { lockKey: key, error })
			);
		}
	}
}

module.exports = { MongoLockManager };
