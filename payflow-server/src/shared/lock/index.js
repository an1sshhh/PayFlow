const { lockKey } = require('./lockKeys.js');
const { MongoLockManager } = require('./LockManager.js');

/**
 * The process-wide lock manager.
 *
 *   const { lockManager, lockKey } = require('../../shared/lock');
 *   await lockManager.withLock(lockKey.payment(id), async () => { ... }, { ttlMs: 15000, waitMs: 5000 });
 */
const lockManager = new MongoLockManager();

module.exports = { lockManager, lockKey, MongoLockManager };
