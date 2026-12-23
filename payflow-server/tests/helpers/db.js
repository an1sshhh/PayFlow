const path = require('path');

const mongoose = require('mongoose');

const config = require('../../src/config.js');
const Database = require('../../src/database/index.js');
const { randomString } = require('../../src/shared/utils/ids.js');

require('../../src/database/models/index.js');

const TEST_PREFIX = config.db.testDbPrefix;

function uriForDb(dbName) {
	const [left, query] = config.db.uri.split('?');
	const hostPart = left.replace(/\/[^/]*$/, '');
	return `${hostPart}/${dbName}${query ? `?${query}` : ''}`;
}

/**
 * Connects Mongoose to a brand-new, uniquely named database (`payflow_test_<label>_<random>`)
 * and builds every index. One database per test FILE: call in beforeAll and pair with
 * dropTestDb() in afterAll. The dev database is never touched (Database.connect refuses
 * anything that is not `payflow_test_*` under NODE_ENV=test).
 *
 * @param {string} [label] defaults to the test file name
 * @returns {Promise<{ name: string, uri: string }>}
 */
async function createTestDb(label) {
	const testPath = expect.getState().testPath || 'test';
	const base = (label || path.basename(testPath).replace(/\.test\.js$/, ''))
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.slice(0, 24);
	// MongoDB limits database names to 63 characters.
	const name = `${TEST_PREFIX}${base}_${randomString(10).toLowerCase()}`;
	const uri = uriForDb(name);
	await Database.connect(uri);
	await Database.ensureIndexes();
	return { name, uri };
}

/** Drops the current test database and disconnects. Refuses to drop anything that is not a test database. */
async function dropTestDb() {
	const connection = mongoose.connection;
	if (connection.readyState === 1 && connection.db) {
		const name = connection.db.databaseName;
		if (!name.startsWith(TEST_PREFIX)) {
			throw new Error(`dropTestDb: refusing to drop non-test database "${name}"`);
		}
		await connection.db.dropDatabase();
	}
	await Database.disconnect();
}

/** Removes every document from every collection (indexes stay). For beforeEach isolation. */
async function clearTestDb() {
	const connection = mongoose.connection;
	if (!connection.db || !connection.db.databaseName.startsWith(TEST_PREFIX)) {
		throw new Error('clearTestDb: not connected to a test database');
	}
	await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
}

/**
 * Registers the standard per-file database lifecycle:
 *
 *   describe('payments', () => {
 *     useTestDb();
 *     ...
 *   });
 *
 * @param {string} [label]
 */
function useTestDb(label) {
	beforeAll(async () => {
		await createTestDb(label);
	});
	afterAll(async () => {
		await dropTestDb();
	});
}

module.exports = { createTestDb, dropTestDb, clearTestDb, useTestDb };
