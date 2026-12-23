const mongoose = require('mongoose');

const Database = require('./index.js');
const Merchant = require('./models/merchant.js');
const { useTestDb } = require('../../tests/helpers');

describe('database', () => {
	useTestDb();

	it('refuses to connect to a non-test database under NODE_ENV=test', async () => {
		await expect(Database.connect('mongodb://127.0.0.1:27017/payflow?replicaSet=rs0')).rejects.toThrow(
			/Refusing to connect to database "payflow"/
		);
		expect(Database.dbNameFromUri('mongodb://127.0.0.1:27017/payflow?replicaSet=rs0')).toBe('payflow');
		expect(Database.dbNameFromUri('mongodb://user:pw@a:1,b:2/payflow_test_x')).toBe('payflow_test_x');
	});

	it('answers the health check while connected', async () => {
		expect(await Database.healthCheck()).toBe(true);
	});

	it('builds the indexes every model declares', async () => {
		const indexes = await Merchant.collection.indexes();
		expect(indexes.find((index) => index.key.slug === 1)).toMatchObject({ unique: true });
		const lockIndexes = await mongoose.connection.db.collection('locks').indexes();
		expect(lockIndexes.some((index) => index.expireAfterSeconds !== undefined)).toBe(true);
	});

	it('ensureIndexes repairs an index whose definition differs from the schema', async () => {
		const collection = Merchant.collection;
		const declared = (await collection.indexes()).find((index) => index.key.slug === 1);

		// Simulate a database created by an older version: same index name, other options.
		await collection.dropIndex(declared.name);
		await collection.createIndex({ slug: 1 }, { name: declared.name, sparse: true });
		await collection.createIndex({ legacyField: 1 }, { name: 'legacyField_1' });

		await Database.ensureIndexes();

		const after = await collection.indexes();
		expect(after.find((index) => index.name === declared.name)).toMatchObject({ unique: true });
		expect(after.find((index) => index.name === declared.name).sparse).toBeUndefined();
		expect(after.find((index) => index.name === 'legacyField_1')).toBeUndefined();
	});

	it('ensureIndexes is idempotent', async () => {
		const before = await Merchant.collection.indexes();
		await Database.ensureIndexes();
		await Database.ensureIndexes();
		expect(await Merchant.collection.indexes()).toEqual(before);
	});

	it('classifies duplicate key errors', async () => {
		const merchant = { name: 'Dup', slug: 'dup-slug', contactEmail: 'dup@example.test' };
		await Merchant.create(merchant);
		const error = await Merchant.create(merchant).catch((caught) => caught);
		expect(Database.isDuplicateKeyError(error)).toBe(true);
		expect(Database.isDuplicateKeyError(new Error('other'))).toBe(false);
		expect(Database.isTransientTransactionError(new Error('other'))).toBe(false);
	});

	it('withTransaction retries the body after a transient write conflict', async () => {
		const created = await Merchant.create({ name: 'Tx', slug: 'tx-slug', contactEmail: 'tx@example.test' });
		let runs = 0;

		await Database.withTransaction(async (session) => {
			runs++;
			await Merchant.updateOne({ _id: created._id }, { $set: { name: `Tx run ${runs}` } }, { session });
			if (runs === 1) {
				const conflict = new Error('WriteConflict');
				conflict.errorLabels = ['TransientTransactionError'];
				throw conflict;
			}
		});

		expect(runs).toBe(2);
		expect((await Merchant.findById(created._id).lean()).name).toBe('Tx run 2');
	});

	function transientConflict() {
		const conflict = new Error('WriteConflict');
		conflict.errorLabels = ['TransientTransactionError'];
		return conflict;
	}

	it('withTransaction gives up after maxRetries attempts when no time budget is given', async () => {
		let runs = 0;
		const error = await Database.withTransaction(
			async () => {
				runs++;
				throw transientConflict();
			},
			{ maxRetries: 3 }
		).catch((caught) => caught);

		expect(runs).toBe(3);
		expect(Database.isTransientTransactionError(error)).toBe(true);
	});

	it('withTransaction keeps retrying past maxRetries while maxRetryTimeMS lasts', async () => {
		let runs = 0;
		const result = await Database.withTransaction(
			async () => {
				runs++;
				if (runs <= 6) throw transientConflict();
				return 'committed';
			},
			{ maxRetries: 2, maxRetryTimeMS: 20_000 }
		);

		expect(result).toBe('committed');
		expect(runs).toBe(7);
	});

	it('withTransaction stops retrying once maxRetryTimeMS has passed', async () => {
		let runs = 0;
		const startedAt = Date.now();
		const error = await Database.withTransaction(
			async () => {
				runs++;
				throw transientConflict();
			},
			{ maxRetries: 1, maxRetryTimeMS: 300 }
		).catch((caught) => caught);

		expect(Database.isTransientTransactionError(error)).toBe(true);
		expect(runs).toBeGreaterThan(1);
		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(300);
	});

	it('withTransaction does not retry an error that is not transient', async () => {
		let runs = 0;
		await expect(
			Database.withTransaction(
				async () => {
					runs++;
					throw new Error('validation failed');
				},
				{ maxRetries: 5, maxRetryTimeMS: 20_000 }
			)
		).rejects.toThrow('validation failed');
		expect(runs).toBe(1);
	});
});
