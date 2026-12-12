const os = require('os');

const mongoose = require('mongoose');

const config = require('../config.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { sleep } = require('../shared/utils/sleep.js');
const { StepStatus } = require('../types/stepStatus.js');

mongoose.set('strictQuery', true);

const DEFAULT_TRANSACTION_RETRIES = 5;
const RETRY_BASE_DELAY_MS = 5;
const RETRY_MAX_DELAY_MS = 200;

/** @returns {string} database name inside a mongodb:// URI */
function dbNameFromUri(uri) {
	const withoutQuery = uri.split('?')[0];
	const afterHosts = withoutQuery.replace(/^mongodb(\+srv)?:\/\/[^/]+/, '');
	return decodeURIComponent(afterHosts.replace(/^\//, ''));
}

/**
 * Connects the default Mongoose connection. The server must be a replica set (transactions).
 * Safety net: under NODE_ENV=test only `payflow_test_*` databases are accepted, so a test can
 * never read or drop the dev database.
 * @param {string} [uri] defaults to config.db.uri
 */
async function connect(uri = config.db.uri) {
	const dbName = dbNameFromUri(uri);
	if (config.isTest && !dbName.startsWith(config.db.testDbPrefix)) {
		throw new Error(
			`Refusing to connect to database "${dbName}" under NODE_ENV=test (expected "${config.db.testDbPrefix}*").`
		);
	}
	if (mongoose.connection.readyState === 1) return mongoose;

	await mongoose.connect(uri, {
		// Indexes are built explicitly and awaited by ensureIndexes() at boot, never in the background.
		autoIndex: false,
		maxPoolSize: config.db.maxPoolSize,
		serverSelectionTimeoutMS: 8000,
		socketTimeoutMS: 45000,
		// The driver otherwise loads `os` through a dynamic import(), which Jest's CommonJS sandbox
		// cannot serve. Supplying it is harmless everywhere else.
		runtimeAdapters: { os },
	});

	mongoose.connection.on('error', (error) => {
		AppLogger.error({ step: StepStatus.DB_ERROR }, { message: error?.message });
	});
	AppLogger.info({ step: StepStatus.DB_CONNECTED }, { database: dbName });
	return mongoose;
}

async function disconnect() {
	if (mongoose.connection.readyState !== 0) {
		mongoose.connection.removeAllListeners('error');
		await mongoose.disconnect();
	}
}

/** @returns {Promise<boolean>} true when the database answers a ping */
async function healthCheck() {
	if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return false;
	try {
		await mongoose.connection.db.admin().ping();
		return true;
	} catch {
		return false;
	}
}

function ignoreNamespaceExists(error) {
	if (error?.codeName === 'NamespaceExists') return;
	throw error;
}

/**
 * Builds every index of every registered model and creates the collections. Called at boot and
 * by createTestDb(): unique indexes are correctness-critical (idempotency keys, locks, job
 * dedupe, ledger idempotency), and a collection cannot be created inside a transaction.
 */
async function ensureIndexes() {
	require('./models/index.js');
	const models = Object.values(mongoose.models);
	await Promise.all(models.map((model) => model.createCollection().catch(ignoreNamespaceExists)));
	await Promise.all(models.map((model) => buildModelIndexes(model)));
}

// IndexOptionsConflict / IndexKeySpecsConflict: an index with the same name or keys exists with
// another definition (the schema changed since the database was created).
const INDEX_CONFLICT_CODES = [85, 86];

async function buildModelIndexes(model) {
	try {
		await model.createIndexes();
	} catch (error) {
		if (!INDEX_CONFLICT_CODES.includes(error?.code)) throw error;
		if (config.isProd) {
			// Rebuilding an index on a live production collection must be a deliberate migration.
			throw new Error(
				`Index definitions of "${model.collection.collectionName}" differ from the schema: ${error.message}`
			);
		}
		// Bring the collection in line with the schema: drops the indexes the schema no longer
		// declares and builds the declared ones. Documents are not touched.
		AppLogger.warn(
			{ step: StepStatus.DB_INDEXES_SYNCED },
			{ collection: model.collection.collectionName, reason: error.message }
		);
		await model.syncIndexes();
	}
}

function hasErrorLabel(error, label) {
	if (!error) return false;
	if (typeof error.hasErrorLabel === 'function') return error.hasErrorLabel(label);
	return Array.isArray(error.errorLabels) && error.errorLabels.includes(label);
}

/** WriteConflict / transient network errors: the whole transaction body may be re-run. */
function isTransientTransactionError(error) {
	return hasErrorLabel(error, 'TransientTransactionError');
}

/** @returns {boolean} true for a MongoDB duplicate key error (unique index violation, E11000) */
function isDuplicateKeyError(error) {
	if (!error) return false;
	if (error.code === 11000 || error.code === 11001) return true;
	if (Array.isArray(error.writeErrors) && error.writeErrors.some((item) => (item.code ?? item.err?.code) === 11000)) {
		return true;
	}
	return Boolean(error.cause) && error.cause !== error && isDuplicateKeyError(error.cause);
}

/**
 * Backoff before re-running a transaction body: an exponentially growing step (capped at
 * RETRY_MAX_DELAY_MS) plus a random jitter of up to one more step. Transactions that lost the same
 * write conflict wake up spread over a window as wide as the step; with a fixed few-millisecond
 * jitter they woke up together and collided again on every attempt. Never shorter than the step,
 * so callers relying on the default attempt count wait at least as long as before.
 * @param {number} attempt the attempt that just failed, from 1
 * @returns {number} milliseconds
 */
function retryDelayMs(attempt) {
	const step = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** attempt);
	return step + Math.random() * step;
}

async function commitWithRetry(session) {
	for (let attempt = 0; ; attempt++) {
		try {
			await session.commitTransaction();
			return;
		} catch (error) {
			if (hasErrorLabel(error, 'UnknownTransactionCommitResult') && attempt < 3) {
				await sleep(20 * (attempt + 1));
				continue;
			}
			throw error;
		}
	}
}

/**
 * Runs `fn(session)` inside a multi-document ACID transaction (snapshot read concern, majority
 * write concern) and returns its result.
 *
 *  - EVERY read and write inside must carry the session: `Model.create([doc], { session })`,
 *    `Model.updateOne(filter, update, { session })`, `Model.findOne(filter).session(session)`.
 *  - On a TransientTransactionError (write conflicts between concurrent transactions surface
 *    this way) the WHOLE body is re-run, up to `maxRetries` attempts with jittered backoff. `fn`
 *    must therefore be safe to re-run: no gateway calls, no HTTP, no writes without the session.
 *  - `maxRetryTimeMS` (optional) keeps retrying transient errors past `maxRetries` attempts for as
 *    long as that many milliseconds have not passed since the first attempt. For bodies that write
 *    contended documents (ledger account totals): the number of conflicts grows with the number of
 *    concurrent writers, so a fixed attempt count runs out under load where a time budget does not.
 *  - Commit is retried on UnknownTransactionCommitResult.
 *  - Any other error aborts the transaction and is rethrown unchanged (ApiError included).
 *  - A duplicate key error inside a transaction aborts it: check-then-insert inside, or catch it
 *    OUTSIDE withTransaction().
 *  - `options.session` joins a transaction that is already open: `fn` runs on that session and
 *    commit / abort stays with the outer caller. This is how a service function takes part in its
 *    caller's transaction: `withTransaction(fn, { session: opts.session })`.
 *
 * @template T
 * @param {(session: import('mongoose').ClientSession) => Promise<T>} fn
 * @param {{ maxRetries?: number, maxRetryTimeMS?: number,
 *           session?: import('mongoose').ClientSession | null }} [options]
 * @returns {Promise<T>}
 */
async function withTransaction(fn, options = {}) {
	if (options.session) {
		if (!options.session.inTransaction()) {
			throw new Error('withTransaction: the provided session has no active transaction');
		}
		return fn(options.session);
	}

	const maxRetries = options.maxRetries ?? DEFAULT_TRANSACTION_RETRIES;
	const maxRetryTimeMS = options.maxRetryTimeMS ?? 0;
	const startedAt = Date.now();
	// Attempts left: under the attempt cap, or (with a time budget) while the budget lasts.
	const canRetry = (error, attempt) =>
		isTransientTransactionError(error) &&
		(attempt < maxRetries || (maxRetryTimeMS > 0 && Date.now() - startedAt < maxRetryTimeMS));

	const session = await mongoose.connection.startSession();
	try {
		for (let attempt = 1; ; attempt++) {
			session.startTransaction({ readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
			let result;
			try {
				result = await fn(session);
			} catch (error) {
				if (session.inTransaction()) await session.abortTransaction().catch(() => undefined);
				if (canRetry(error, attempt)) {
					await sleep(retryDelayMs(attempt));
					continue;
				}
				throw error;
			}

			try {
				await commitWithRetry(session);
				return result;
			} catch (error) {
				if (canRetry(error, attempt)) {
					await sleep(retryDelayMs(attempt));
					continue;
				}
				throw error;
			}
		}
	} finally {
		await session.endSession();
	}
}

module.exports = {
	connect,
	disconnect,
	healthCheck,
	ensureIndexes,
	withTransaction,
	isTransientTransactionError,
	isDuplicateKeyError,
	dbNameFromUri,
};
