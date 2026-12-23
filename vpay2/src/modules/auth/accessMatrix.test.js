const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	asUser,
} = require('../../../tests/helpers');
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
		['POST', '/core/users', { email: 'intruder@example.test', name: 'Intruder', role: 'admin', password: PASSWORD }],
		['PATCH', `/core/users/${target.user2._id}`, { role: 'admin' }],
		['POST', `/core/users/${target.user2._id}/reset-password`, { newPassword: PASSWORD }],
		['DELETE', `/core/users/${target.user2._id}`, undefined],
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

	it('a merchant user cannot reach the staff identity surface', async () => {
		const before = await snapshot();
		const activityBefore = await ActivityLog.countDocuments();
		const reads = [
			['GET', '/core/users'],
			['GET', '/core/merchants'],
		];

		for (const endpoint of [...reads, ...mutations(team)]) {
			for (const user of [team.user, team.user2]) {
				const res = await call(user, endpoint);
				expect({ endpoint: endpoint.slice(0, 2), status: res.status, code: res.body.error?.code }).toEqual({
					endpoint: endpoint.slice(0, 2),
					status: 403,
					code: 'FORBIDDEN',
				});
			}
		}

		expect(await snapshot()).toEqual(before);
		expect(await ActivityLog.countDocuments()).toBe(activityBefore);
	});

	it('an admin cannot mutate a staff user', async () => {
		const admin = await createAdmin();
		const superAdmin = await createSuperAdmin();
		const before = await snapshot();

		const res = await asUser(admin).patch(`/core/users/${superAdmin._id}`).send({ role: 'merchant' });

		expect(res.status).toBe(403);
		expect(await snapshot()).toEqual(before);
	});

	it('a merchant user can never change another merchant: by path, by id, or by naming it', async () => {
		const before = await snapshot();

		for (const endpoint of mutations(other)) {
			const res = await call(team.user, endpoint);
			// Every identity mutation is staff-only, and what names the other merchant never reaches it.
			expect({ endpoint: endpoint.slice(0, 2), status: res.status }).toEqual({
				endpoint: endpoint.slice(0, 2),
				status: 403,
			});
		}

		// Naming the other merchant explicitly is refused before anything runs.
		for (const endpoint of mutations(other)) {
			const res = await call(team.user, endpoint, { merchantId: other.merchant._id });
			expect({ path: endpoint[1], status: res.status }).toEqual({ path: endpoint[1], status: 403 });
		}

		const after = await snapshot();
		expect(after.merchants).toEqual(before.merchants);
		expect(after.settings).toEqual(before.settings);
		expect(after.users).toEqual(before.users);
		expect(after.keys).toEqual(before.keys);
	});

	it('reads of another merchant are refused or not found for merchant users', async () => {
		const reads = [
			`/core/merchants/${other.merchant._id}`,
			`/core/merchants/${other.merchant._id}/settings`,
			`/core/users/${other.user2._id}`,
		];
		for (const user of [team.user, team.user2]) {
			for (const path of reads) {
				const res = await asUser(user).get(path);
				expect([403, 404]).toContain(res.status);
				expect(res.body.data).toBeNull();
			}
		}
	});
});
