const { useTestDb, clearTestDb, createAdmin, createMerchantWithTeam, asUser } = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const ApiKey = require('../../database/models/apiKey.js');
const Merchant = require('../../database/models/merchant.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const User = require('../../database/models/user.js');

/**
 * Role and tenancy matrix of the identity endpoints (docs/CONTRACT.md sections 10 and 13.1-13.5).
 * Every mutating endpoint is called by roles that must be refused, and by users of another
 * merchant; afterwards the identity collections must be byte-for-byte unchanged.
 */

const PASSWORD = 'Matrix#Pass99';

/** Everything an identity endpoint could change, without volatile fields. */
async function snapshot() {
	const VOLATILE = ['updatedAt', 'lastLoginAt', 'lastUsedAt'];
	const strip = (docs) =>
		docs.map((doc) => Object.fromEntries(Object.entries(doc).filter(([key]) => !VOLATILE.includes(key))));
	const [merchants, settings, users, keys] = await Promise.all([
		Merchant.find({}).sort({ _id: 1 }).lean(),
		MerchantSettings.find({}).sort({ _id: 1 }).lean(),
		User.find({}).select('+passwordHash').sort({ _id: 1 }).lean(),
		ApiKey.find({}).select('+keyHash').sort({ _id: 1 }).lean(),
	]);
	return { merchants: strip(merchants), settings: strip(settings), users: strip(users), keys: strip(keys) };
}

/** The mutating endpoints of the identity modules, aimed at merchant `target`. */
function mutations(target) {
	return [
		['POST', '/core/merchants', { name: 'Shadow Store', contactEmail: 'shadow@example.test' }],
		['PATCH', `/core/merchants/${target.merchant._id}`, { name: 'Hijacked' }],
		['PATCH', `/core/merchants/${target.merchant._id}/status`, { status: 'SUSPENDED' }],
		['PATCH', `/core/merchants/${target.merchant._id}/settings`, { captureMode: 'manual' }],
		['POST', '/core/users', { email: 'intruder@example.test', name: 'Intruder', role: 'owner', password: PASSWORD }],
		['PATCH', `/core/users/${target.developer._id}`, { role: 'owner' }],
		['POST', `/core/users/${target.developer._id}/reset-password`, { newPassword: PASSWORD }],
		['DELETE', `/core/users/${target.developer._id}`, undefined],
		['POST', '/core/api-keys', { name: 'Stolen' }],
		['POST', `/core/api-keys/${target.apiKey._id}/rotate`, {}],
		['DELETE', `/core/api-keys/${target.apiKey._id}`, undefined],
	];
}

function call(user, [method, path, body], options) {
	const req = asUser(user, options)[method.toLowerCase()](path);
	return body === undefined ? req : req.send(body);
}

describe('identity access matrix', () => {
	useTestDb();
	let team;
	let other;

	beforeEach(async () => {
		await clearTestDb();
		await createAdmin();
		team = await createMerchantWithTeam();
		other = await createMerchantWithTeam();
	});

	it('an analyst cannot mutate anything, not even on their own merchant', async () => {
		const before = await snapshot();
		const activityBefore = await ActivityLog.countDocuments();

		for (const endpoint of mutations(team)) {
			const res = await call(team.analyst, endpoint);
			expect({ endpoint: endpoint.slice(0, 2), status: res.status, code: res.body.error?.code }).toEqual({
				endpoint: endpoint.slice(0, 2),
				status: 403,
				code: 'FORBIDDEN',
			});
		}

		expect(await snapshot()).toEqual(before);
		expect(await ActivityLog.countDocuments()).toBe(activityBefore);
	});

	it('a developer can manage API keys but nothing else of the identity surface', async () => {
		const before = await snapshot();
		const allowed = new Set(['/core/api-keys']);

		for (const endpoint of mutations(team)) {
			if ([...allowed].some((prefix) => endpoint[1].startsWith(prefix))) continue;
			const res = await call(team.developer, endpoint);
			expect({ endpoint: endpoint.slice(0, 2), status: res.status }).toEqual({
				endpoint: endpoint.slice(0, 2),
				status: 403,
			});
		}
		expect(await snapshot()).toEqual(before);
	});

	it('an owner can never change another merchant: by path, by id, or by naming it', async () => {
		const before = await snapshot();

		for (const endpoint of mutations(other)) {
			const [, path] = endpoint;
			const res = await call(team.owner, endpoint);
			if (path === '/core/merchants' || path.endsWith('/status')) {
				// Admin-only endpoints.
				expect(res.status).toBe(403);
			} else if (path === '/core/users' || path === '/core/api-keys') {
				// Creates land on the owner's own merchant; they are not part of this check.
				continue;
			} else if (path.startsWith('/core/merchants/')) {
				// The merchant is in the path: refused by the scope check.
				expect({ path, status: res.status }).toEqual({ path, status: 403 });
			} else {
				// Resources of another merchant loaded by id do not exist for the caller.
				expect({ path, status: res.status, code: res.body.error?.code }).toEqual({
					path,
					status: 404,
					code: 'NOT_FOUND',
				});
			}
		}

		// Naming the other merchant explicitly is refused before anything runs.
		for (const endpoint of mutations(other)) {
			const res = await call(team.owner, endpoint, { merchantId: other.merchant._id });
			expect({ path: endpoint[1], status: res.status }).toEqual({ path: endpoint[1], status: 403 });
		}

		const after = await snapshot();
		expect(after.merchants).toEqual(before.merchants);
		expect(after.settings).toEqual(before.settings);
		expect(after.users.filter((user) => user.merchantId === other.merchant._id)).toEqual(
			before.users.filter((user) => user.merchantId === other.merchant._id)
		);
		expect(after.keys.filter((key) => key.merchantId === other.merchant._id)).toEqual(
			before.keys.filter((key) => key.merchantId === other.merchant._id)
		);
	});

	it('reads of another merchant are refused or not found for every merchant role', async () => {
		const reads = [
			`/core/merchants/${other.merchant._id}`,
			`/core/merchants/${other.merchant._id}/settings`,
			`/core/users/${other.developer._id}`,
		];
		for (const user of [team.owner, team.developer, team.analyst]) {
			for (const path of reads) {
				const res = await asUser(user).get(path);
				expect([403, 404]).toContain(res.status);
				expect(res.body.data).toBeNull();
			}
		}
	});
});
