const { lockManager, lockKey, MongoLockManager } = require('./index.js');
const { useTestDb } = require('../../../tests/helpers');
const Lock = require('../../database/models/lock.js');
const { randomString } = require('../utils/ids.js');
const { sleep } = require('../utils/sleep.js');

const newKey = (name) => `test:${name}:${randomString(8)}`;

describe('MongoLockManager', () => {
	useTestDb();

	it('acquires a free lock and refuses a second holder until it is released', async () => {
		const key = newKey('basic');

		const first = await lockManager.acquire(key, { ttlMs: 5000 });
		expect(first).toMatchObject({ key, owner: expect.any(String) });
		expect(await lockManager.isLocked(key)).toBe(true);

		expect(await lockManager.acquire(key, { ttlMs: 5000 })).toBeNull();

		expect(await lockManager.release(first)).toBe(true);
		expect(await lockManager.isLocked(key)).toBe(false);

		const second = await lockManager.acquire(key, { ttlMs: 5000 });
		expect(second).not.toBeNull();
		expect(second.owner).not.toBe(first.owner);
		await lockManager.release(second);
	});

	it('lets exactly one of many concurrent acquirers win', async () => {
		const key = newKey('race');
		const contenders = 25;

		const handles = await Promise.all(
			Array.from({ length: contenders }, () => lockManager.acquire(key, { ttlMs: 5000 }))
		);
		const winners = handles.filter(Boolean);

		expect(winners).toHaveLength(1);
		expect(await Lock.countDocuments({ _id: key })).toBe(1);
		await lockManager.release(winners[0]);
	});

	it('lets exactly one concurrent acquirer win a lock whose lease expired', async () => {
		const key = newKey('expired-race');
		const stale = await lockManager.acquire(key, { ttlMs: 30 });
		expect(stale).not.toBeNull();
		await sleep(80);

		const handles = await Promise.all(Array.from({ length: 20 }, () => lockManager.acquire(key, { ttlMs: 5000 })));
		const winners = handles.filter(Boolean);

		expect(winners).toHaveLength(1);
		expect(winners[0].owner).not.toBe(stale.owner);
		await lockManager.release(winners[0]);
	});

	it('is expiry-safe: a holder whose lease expired cannot release or extend the new holder', async () => {
		const key = newKey('expiry');
		const stale = await lockManager.acquire(key, { ttlMs: 30 });
		await sleep(80);
		expect(await lockManager.isLocked(key)).toBe(false);

		const current = await lockManager.acquire(key, { ttlMs: 5000 });
		expect(current).not.toBeNull();

		expect(await lockManager.release(stale)).toBe(false);
		expect(await lockManager.extend(stale, 5000)).toBe(false);
		expect(await lockManager.isLocked(key)).toBe(true);

		expect(await lockManager.release(current)).toBe(true);
	});

	it('hands out strictly increasing fencing tokens per key', async () => {
		const key = newKey('fencing');
		const tokens = [];
		for (let i = 0; i < 5; i++) {
			const handle = await lockManager.acquire(key, { ttlMs: 5000 });
			tokens.push(handle.fencingToken);
			await lockManager.release(handle);
		}
		for (let i = 1; i < tokens.length; i++) {
			expect(tokens[i]).toBeGreaterThan(tokens[i - 1]);
		}
	});

	it('extends a live lease', async () => {
		const key = newKey('extend');
		const handle = await lockManager.acquire(key, { ttlMs: 5000 });
		const before = handle.expiresAt.getTime();

		expect(await lockManager.extend(handle, 60000)).toBe(true);
		expect(handle.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 50000);

		const stored = await Lock.findById(key).lean();
		expect(stored.expiresAt.getTime()).toBe(handle.expiresAt.getTime());
		expect(stored.owner).toBe(handle.owner);
		await lockManager.release(handle);
	});

	it('waits for a held lock when waitMs is given', async () => {
		const key = newKey('wait');
		const first = await lockManager.acquire(key, { ttlMs: 5000 });
		setTimeout(() => lockManager.release(first), 100);

		const startedAt = Date.now();
		const second = await lockManager.acquire(key, { ttlMs: 5000, waitMs: 10000 });

		expect(second).not.toBeNull();
		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(80);
		await lockManager.release(second);
	});

	describe('withLock', () => {
		it('serializes critical sections: no lost updates under concurrency', async () => {
			const key = newKey('counter');
			let counter = 0;
			let inside = 0;
			let maxInside = 0;

			const work = () =>
				lockManager.withLock(
					key,
					async () => {
						inside++;
						maxInside = Math.max(maxInside, inside);
						const read = counter;
						await sleep(5);
						counter = read + 1;
						inside--;
					},
					{ ttlMs: 5000, waitMs: 10000 }
				);

			await Promise.all(Array.from({ length: 12 }, work));

			expect(counter).toBe(12);
			expect(maxInside).toBe(1);
			expect(await lockManager.isLocked(key)).toBe(false);
		});

		it('throws 409 RESOURCE_LOCKED when the lock is busy and releases after an error', async () => {
			const key = lockKey.payment(`pay_${randomString(22)}`);
			const holder = await lockManager.acquire(key, { ttlMs: 5000 });

			await expect(lockManager.withLock(key, async () => 'never')).rejects.toMatchObject({
				statusCode: 409,
				code: 'RESOURCE_LOCKED',
			});
			await lockManager.release(holder);

			await expect(
				lockManager.withLock(key, async () => {
					throw new Error('boom');
				})
			).rejects.toThrow('boom');
			expect(await lockManager.isLocked(key)).toBe(false);
		});

		it('keeps extending the lease while the critical section runs', async () => {
			const key = newKey('auto-extend');
			const manager = new MongoLockManager({ defaultTtlMs: 3000 });

			const extensions = await manager.withLock(key, async (handle) => {
				const initialExpiry = handle.expiresAt.getTime();
				// The heartbeat (every ttl / 3) must push the expiry forward, more than once.
				let seen = 0;
				let lastExpiry = initialExpiry;
				for (let i = 0; i < 400 && seen < 2; i++) {
					await sleep(25);
					const stored = await Lock.findById(key).lean();
					if (stored.expiresAt.getTime() > lastExpiry) {
						lastExpiry = stored.expiresAt.getTime();
						seen++;
					}
				}
				// Nobody else can take the lock in the meantime.
				expect(await manager.acquire(key, { ttlMs: 100 })).toBeNull();
				return seen;
			});

			expect(extensions).toBe(2);
			expect(await manager.isLocked(key)).toBe(false);
		});

		it('does not extend the lease when autoExtend is off', async () => {
			const key = newKey('no-auto-extend');
			await lockManager.withLock(
				key,
				async (handle) => {
					await sleep(200);
					const stored = await Lock.findById(key).lean();
					expect(stored.expiresAt.getTime()).toBe(handle.expiresAt.getTime());
				},
				{ ttlMs: 300, autoExtend: false }
			);
		});
	});
});
