const { migratePaymentsEnabled } = require('./migration.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchant,
	createMerchantWithTeam,
	api,
	asUser,
	DEFAULT_PASSWORD,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const ApiKey = require('../../database/models/apiKey.js');
const Merchant = require('../../database/models/merchant.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const User = require('../../database/models/user.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { MerchantStatus, Roles } = require('../../types/roles.js');

describe('merchants', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let admin;
	let team;
	let other;

	beforeEach(async () => {
		await clearTestDb();
		admin = await createAdmin();
		team = await createMerchantWithTeam({ name: 'Alpha Traders', slug: 'alpha-traders' });
		other = await createMerchantWithTeam({ name: 'Beta Books', slug: 'beta-books' });
	});

	describe('GET /core/merchants', () => {
		it('lists every merchant for an admin, paginated', async () => {
			await createMerchant({ name: 'Gamma Goods', slug: 'gamma-goods', status: MerchantStatus.SUSPENDED });

			const res = await asUser(admin).get('/core/merchants?limit=2&sort=name');

			expect(res.status).toBe(200);
			expect(res.body.data.map((merchant) => merchant.name)).toEqual(['Alpha Traders', 'Beta Books']);
			expect(res.body.pagination).toEqual({ currentPage: 1, limit: 2, totalPages: 2, totalItems: 3 });

			const second = await asUser(admin).get('/core/merchants?limit=2&sort=name&page=2');
			expect(second.body.data.map((merchant) => merchant.name)).toEqual(['Gamma Goods']);
		});

		it('filters by status and by q (name, slug, contact email)', async () => {
			await createMerchant({
				name: 'Gamma Goods',
				slug: 'gamma-goods',
				contactEmail: 'hello@gamma.example',
				status: MerchantStatus.SUSPENDED,
			});

			const suspended = await asUser(admin).get('/core/merchants?status=SUSPENDED');
			expect(suspended.body.data.map((merchant) => merchant.slug)).toEqual(['gamma-goods']);

			const byName = await asUser(admin).get('/core/merchants?q=beta');
			expect(byName.body.data.map((merchant) => merchant.slug)).toEqual(['beta-books']);

			const byEmail = await asUser(admin).get('/core/merchants?q=HELLO@gamma');
			expect(byEmail.body.data.map((merchant) => merchant.slug)).toEqual(['gamma-goods']);

			// Regular expression characters in q are taken literally.
			const literal = await asUser(admin).get(`/core/merchants?q=${encodeURIComponent('.*')}`);
			expect(literal.body.data).toEqual([]);
		});

		it('is not narrowed by the merchant an admin has selected', async () => {
			const res = await asUser(admin, { merchantId: team.merchant._id }).get('/core/merchants');
			expect(res.body.pagination.totalItems).toBe(2);
		});

		it('rejects an unknown sort field and an unknown status', async () => {
			const sort = await asUser(admin).get('/core/merchants?sort=slug');
			expect(sort.status).toBe(400);
			expect(sort.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { issues: [{ path: 'sort' }] } });

			const status = await asUser(admin).get('/core/merchants?status=CLOSED');
			expect(status.status).toBe(400);
			expect(status.body.error.code).toBe('VALIDATION_ERROR');
		});

		it.each([['user'], ['user2']])('is forbidden for merchant user %s', async (who) => {
			const res = await asUser(team[who]).get('/core/merchants');
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('FORBIDDEN');
		});
	});

	describe('POST /core/merchants', () => {
		const BODY = {
			name: 'Delta Diner',
			contactEmail: 'Billing@Delta.example',
			legalName: 'Delta Diner Private Limited',
			website: 'https://delta.example',
			firstUser: { email: 'chef@delta.example', name: 'Dev Mehta', password: 'Str0ng!Passw0rd' },
		};

		it('creates the merchant with settings, its first user and its credentials', async () => {
			const res = await asUser(admin).post('/core/merchants').send(BODY);

			expect(res.status).toBe(201);
			const merchantId = res.body.data.merchant.id;
			expect(res.body.data.merchant).toMatchObject({
				id: expect.stringMatching(/^mer_/),
				name: 'Delta Diner',
				slug: 'delta-diner',
				contactEmail: 'billing@delta.example',
				legalName: 'Delta Diner Private Limited',
				businessType: null,
				status: 'ACTIVE',
			});
			expect(res.body.data.settings).toMatchObject({ merchantId, captureMode: 'auto', limits: { minAmount: 100 } });
			expect(res.body.data.user).toMatchObject({ email: 'chef@delta.example', role: Roles.MERCHANT, merchantId });
			expect(res.body.data.credentials).toMatchObject({ mid: merchantId, secret: expect.stringMatching(/^pf_sk_/) });

			const firstUser = await User.findOne({ email: 'chef@delta.example' }).lean();
			expect(firstUser).toMatchObject({
				role: Roles.MERCHANT,
				merchantId,
				createdBy: admin._id,
				merchantAccess: { role: 'ADMIN', permissions: [] },
			});
			const login = await api()
				.post('/core/auth/login')
				.send({ email: 'chef@delta.example', password: 'Str0ng!Passw0rd' });
			expect(login.status).toBe(200);

			const actions = (await ActivityLog.find({ merchantId }).lean()).map((entry) => entry.action);
			expect(actions).toEqual(expect.arrayContaining([ActivityActions.MERCHANT_CREATED, ActivityActions.USER_CREATED]));
			expect(JSON.stringify(await ActivityLog.find().lean())).not.toContain('Str0ng!Passw0rd');
		});

		it('suffixes a slug that is taken', async () => {
			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ ...BODY, name: 'Alpha Traders', contactEmail: 'second@alpha.example' });

			expect(res.status).toBe(201);
			expect(res.body.data.merchant.slug).toBe('alpha-traders-2');
			expect(await User.countDocuments({ merchantId: res.body.data.merchant.id })).toBe(1);
		});

		it('answers 409 EMAIL_ALREADY_EXISTS when the user email is taken and creates nothing', async () => {
			const before = await Merchant.countDocuments();
			const keysBefore = await ApiKey.countDocuments();

			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ ...BODY, firstUser: { ...BODY.firstUser, email: team.user.email } });

			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
			expect(await Merchant.countDocuments()).toBe(before);
			expect(await MerchantSettings.countDocuments()).toBe(before);
			expect(await ApiKey.countDocuments()).toBe(keysBefore);
		});

		it('validates the body', async () => {
			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ name: 'D', slug: 'mine', firstUser: { email: 'x@delta.example', name: 'X', password: 'weak' } });

			expect(res.status).toBe(400);
			expect(res.body.error.details.issues.map((issue) => issue.path)).toEqual(
				expect.arrayContaining(['name', 'contactEmail', 'firstUser.password', 'slug'])
			);
		});

		it('is forbidden for a merchant user', async () => {
			const res = await asUser(team.user).post('/core/merchants').send(BODY);
			expect(res.status).toBe(403);
			expect(await Merchant.countDocuments({ slug: 'delta-diner' })).toBe(0);
		});
	});

	describe('GET /core/merchants/:merchantId', () => {
		it.each([['user'], ['user2']])('returns the own merchant with settings to merchant user %s', async (role) => {
			const res = await asUser(team[role]).get(`/core/merchants/${team.merchant._id}`);

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				id: team.merchant._id,
				slug: 'alpha-traders',
				settings: { merchantId: team.merchant._id, routing: { fallbackEnabled: true, maxAttempts: 3 } },
			});
		});

		it('never shows another merchant to a merchant user', async () => {
			for (const role of ['user', 'user2']) {
				const res = await asUser(team[role]).get(`/core/merchants/${other.merchant._id}`);
				expect(res.status).toBe(403);
				expect(res.body.data).toBeNull();
			}
		});

		it('lets an admin read any merchant and answers 404 for an unknown one', async () => {
			const found = await asUser(admin).get(`/core/merchants/${other.merchant._id}`);
			expect(found.status).toBe(200);
			expect(found.body.data.slug).toBe('beta-books');

			const missing = await asUser(admin).get('/core/merchants/mer_doesNotExist0000000001');
			expect(missing.status).toBe(404);
			expect(missing.body.error).toMatchObject({
				code: 'MERCHANT_NOT_FOUND',
				details: { resource: 'Merchant', id: 'mer_doesNotExist0000000001' },
			});
		});
	});

	describe('PATCH /core/merchants/:merchantId', () => {
		it('lets an admin update the profile and records the change', async () => {
			const res = await asUser(admin)
				.patch(`/core/merchants/${team.merchant._id}`)
				.send({ name: 'Alpha Traders Ltd', website: 'https://alpha.example', businessType: 'retail' });

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				name: 'Alpha Traders Ltd',
				website: 'https://alpha.example',
				businessType: 'retail',
				slug: 'alpha-traders',
			});

			const entry = await ActivityLog.findOne({ action: ActivityActions.MERCHANT_UPDATED }).lean();
			expect(entry).toMatchObject({
				merchantId: team.merchant._id,
				resourceId: team.merchant._id,
				actor: { id: admin._id, role: 'admin' },
				changes: {
					before: { name: 'Alpha Traders', website: null, businessType: null },
					after: { name: 'Alpha Traders Ltd', website: 'https://alpha.example', businessType: 'retail' },
				},
			});
		});

		it('clears an optional field with an empty string', async () => {
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { website: 'https://alpha.example' } });

			const res = await asUser(admin).patch(`/core/merchants/${team.merchant._id}`).send({ website: '' });

			expect(res.status).toBe(200);
			expect(res.body.data.website).toBeNull();
		});

		it.each([['user'], ['user2']])('is forbidden for merchant user %s, also on the own merchant', async (who) => {
			const res = await asUser(team[who]).patch(`/core/merchants/${team.merchant._id}`).send({ name: 'Hacked' });

			expect(res.status).toBe(403);
			expect((await Merchant.findById(team.merchant._id).lean()).name).toBe('Alpha Traders');
		});

		it('never lets a merchant user change another merchant', async () => {
			const res = await asUser(team.user).patch(`/core/merchants/${other.merchant._id}`).send({ name: 'Hacked' });

			expect(res.status).toBe(403);
			expect((await Merchant.findById(other.merchant._id).lean()).name).toBe('Beta Books');
		});

		it('rejects an empty body, unknown fields and fields that cannot be changed', async () => {
			const empty = await asUser(admin).patch(`/core/merchants/${team.merchant._id}`).send({});
			expect(empty.status).toBe(400);

			const forbiddenFields = await asUser(admin)
				.patch(`/core/merchants/${team.merchant._id}`)
				.send({ status: 'SUSPENDED', slug: 'new-slug' });
			expect(forbiddenFields.status).toBe(400);
			expect(forbiddenFields.body.error.code).toBe('VALIDATION_ERROR');
		});

		it('answers 404 to an admin for an unknown merchant', async () => {
			const res = await asUser(admin).patch('/core/merchants/mer_doesNotExist0000000001').send({ name: 'Nobody' });
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe('MERCHANT_NOT_FOUND');
		});
	});

	describe('PATCH /core/merchants/:merchantId/status', () => {
		it('suspends a merchant: its users are refused at once, and activating restores them', async () => {
			const before = await asUser(team.user).get('/core/auth/me');
			expect(before.status).toBe(200);

			const suspend = await asUser(admin)
				.patch(`/core/merchants/${team.merchant._id}/status`)
				.send({ status: 'SUSPENDED', reason: 'Chargeback review' });
			expect(suspend.status).toBe(200);
			expect(suspend.body.data.status).toBe('SUSPENDED');

			const during = await asUser(team.user).get('/core/auth/me');
			expect(during.status).toBe(403);
			expect(during.body.error.code).toBe('MERCHANT_SUSPENDED');
			const login = await api().post('/core/auth/login').send({ email: team.user.email, password: DEFAULT_PASSWORD });
			expect(login.status).toBe(403);
			// The other merchant is not affected.
			expect((await asUser(other.user).get('/core/auth/me')).status).toBe(200);

			const activate = await asUser(admin)
				.patch(`/core/merchants/${team.merchant._id}/status`)
				.send({ status: 'ACTIVE' });
			expect(activate.body.data.status).toBe('ACTIVE');
			expect((await asUser(team.user).get('/core/auth/me')).status).toBe(200);

			const entries = await ActivityLog.find({ action: ActivityActions.MERCHANT_STATUS_CHANGED })
				.sort({ createdAt: 1, _id: 1 })
				.lean();
			expect(entries).toHaveLength(2);
			expect(entries[0]).toMatchObject({
				changes: { before: { status: 'ACTIVE' }, after: { status: 'SUSPENDED' } },
				metadata: { reason: 'Chargeback review' },
				actor: { id: admin._id, role: 'admin' },
			});
		});

		it('changes nothing when the merchant already has the status', async () => {
			const res = await asUser(admin).patch(`/core/merchants/${team.merchant._id}/status`).send({ status: 'ACTIVE' });

			expect(res.status).toBe(200);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_STATUS_CHANGED })).toBe(0);
		});

		it('is forbidden for a merchant user, also on the own merchant', async () => {
			const res = await asUser(team.user)
				.patch(`/core/merchants/${team.merchant._id}/status`)
				.send({ status: 'SUSPENDED' });

			expect(res.status).toBe(403);
			expect((await Merchant.findById(team.merchant._id).lean()).status).toBe('ACTIVE');
		});

		it('validates the status and answers 404 for an unknown merchant', async () => {
			const invalid = await asUser(admin)
				.patch(`/core/merchants/${team.merchant._id}/status`)
				.send({ status: 'CLOSED' });
			expect(invalid.status).toBe(400);

			const missing = await asUser(admin)
				.patch('/core/merchants/mer_doesNotExist0000000001/status')
				.send({ status: 'SUSPENDED' });
			expect(missing.status).toBe(404);
		});
	});

	describe('GET /core/merchants/:merchantId/settings', () => {
		it('returns the payment configuration to every user of the merchant', async () => {
			for (const role of ['user', 'user2']) {
				const res = await asUser(team[role]).get(`/core/merchants/${team.merchant._id}/settings`);
				expect(res.status).toBe(200);
				expect(res.body.data.routing).not.toHaveProperty('enabledGateways');
				expect(res.body.data.routing).not.toHaveProperty('defaultStrategy');
				expect(res.body.data.routing).not.toHaveProperty('weights');
				expect(res.body.data).toMatchObject({
					id: expect.stringMatching(/^mset_/),
					merchantId: team.merchant._id,
					defaultCurrency: 'INR',
					captureMode: 'auto',
					paymentsEnabled: true,
					routing: { fallbackEnabled: true, maxAttempts: 3 },
					pricing: { platformFeeBps: 25, platformFeeFixed: 0 },
					limits: { minAmount: 100, maxAmount: 50000000 },
				});
			}
		});

		it('creates the defaults for a merchant that has no settings document yet', async () => {
			await MerchantSettings.deleteOne({ merchantId: team.merchant._id });

			const res = await asUser(team.user).get(`/core/merchants/${team.merchant._id}/settings`);

			expect(res.status).toBe(200);
			expect(res.body.data.merchantId).toBe(team.merchant._id);
			expect(await MerchantSettings.countDocuments({ merchantId: team.merchant._id })).toBe(1);
		});

		it('returns the default permissions and no contacts for an old settings document', async () => {
			await MerchantSettings.collection.updateOne(
				{ merchantId: team.merchant._id },
				{ $unset: { permissions: '', contacts: '' } }
			);

			const res = await asUser(admin).get(`/core/merchants/${team.merchant._id}/settings`);

			expect(res.status).toBe(200);
			expect(res.body.data.permissions).toEqual({ allowRefund: true, allowStatusCheck: true });
			expect(res.body.data.contacts).toEqual([]);
		});

		it('is closed to users of another merchant and 404 for an unknown merchant', async () => {
			const foreign = await asUser(team.user2).get(`/core/merchants/${other.merchant._id}/settings`);
			expect(foreign.status).toBe(403);

			const missing = await asUser(admin).get('/core/merchants/mer_doesNotExist0000000001/settings');
			expect(missing.status).toBe(404);
		});
	});

	describe('PATCH /core/merchants/:merchantId/settings', () => {
		const settingsUrl = (merchantId) => `/core/merchants/${merchantId}/settings`;

		const patch = (body) => asUser(admin).patch(settingsUrl(team.merchant._id)).send(body);

		it('merges one permission without resetting the other', async () => {
			await patch({ permissions: { allowStatusCheck: false } });
			const res = await patch({ permissions: { allowRefund: false } });

			expect(res.status).toBe(200);
			expect(res.body.data.permissions).toEqual({ allowRefund: false, allowStatusCheck: false });
		});

		it('answers with both permissions when an old settings document changes one', async () => {
			await MerchantSettings.collection.updateOne(
				{ merchantId: team.merchant._id },
				{ $unset: { permissions: '', contacts: '' } }
			);

			const res = await patch({ permissions: { allowRefund: false } });

			expect(res.status).toBe(200);
			expect(res.body.data.permissions).toEqual({ allowRefund: false, allowStatusCheck: true });
			expect(res.body.data.contacts).toEqual([]);
		});

		it('replaces the whole contacts list and lowercases emails', async () => {
			const first = await patch({
				contacts: [
					{ name: 'Ops', phone: '+919800000000', email: 'Ops@Example.com' },
					{ name: 'Finance', email: 'fin@example.com' },
				],
			});
			expect(first.status).toBe(200);
			expect(first.body.data.contacts).toEqual([
				{ name: 'Ops', phone: '+919800000000', email: 'ops@example.com' },
				{ name: 'Finance', phone: null, email: 'fin@example.com' },
			]);

			const res = await patch({ contacts: [{ name: 'Ops', phone: null, email: 'ops@example.com' }] });
			expect(res.body.data.contacts).toEqual([{ name: 'Ops', phone: null, email: 'ops@example.com' }]);

			expect((await patch({ contacts: [] })).body.data.contacts).toEqual([]);
		});

		it('accepts contact emails on any top-level domain, like user emails', async () => {
			const res = await patch({ contacts: [{ name: 'Finance Desk', email: 'Finance@Demo.test' }] });

			expect(res.status).toBe(200);
			expect(res.body.data.contacts).toEqual([{ name: 'Finance Desk', phone: null, email: 'finance@demo.test' }]);
		});

		it('validates contacts and permissions', async () => {
			const bad = [
				{ contacts: [{ name: '', email: 'a@example.com' }] },
				{ contacts: [{ name: 'A', email: 'not-an-email' }] },
				{ contacts: [{ name: 'A', email: 'a@example.com', phone: '12' }] },
				{ contacts: Array.from({ length: 21 }, (_, i) => ({ name: `C${i}`, email: `c${i}@example.com` })) },
				{ permissions: { allowRefund: 'yes' } },
				{ permissions: {} },
			];
			for (const body of bad) {
				const res = await patch(body);
				expect(res.status).toBe(400);
			}
		});

		it('merchant users cannot change permissions or contacts', async () => {
			for (const body of [{ permissions: { allowRefund: false } }, { contacts: [] }]) {
				const res = await asUser(team.user).patch(settingsUrl(team.merchant._id)).send(body);
				expect(res.status).toBe(403);
			}
			const stored = await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean();
			expect(stored.permissions?.allowRefund ?? true).toBe(true);
		});

		it('lets an admin change the payment configuration, merging nested objects', async () => {
			await createGateways();

			const res = await asUser(admin)
				.patch(settingsUrl(team.merchant._id))
				.send({
					captureMode: 'manual',
					routing: { fallbackEnabled: false, maxAttempts: 2 },
					limits: { maxAmount: 2500000 },
				});

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				captureMode: 'manual',
				defaultCurrency: 'INR',
				routing: { fallbackEnabled: false, maxAttempts: 2 },
				limits: { minAmount: 100, maxAmount: 2500000 },
				pricing: { platformFeeBps: 25 },
				updatedBy: admin._id,
			});

			const stored = await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean();
			expect(stored.routing).toEqual({ fallbackEnabled: false, maxAttempts: 2 });

			const entry = await ActivityLog.findOne({ action: ActivityActions.MERCHANT_SETTINGS_UPDATED }).lean();
			expect(entry).toMatchObject({
				merchantId: team.merchant._id,
				resourceType: 'MerchantSettings',
				changes: {
					before: {
						captureMode: 'auto',
						routing: { fallbackEnabled: true, maxAttempts: 3 },
						limits: { maxAmount: 50000000 },
					},
					after: {
						captureMode: 'manual',
						routing: { fallbackEnabled: false, maxAttempts: 2 },
						limits: { maxAmount: 2500000 },
					},
				},
			});

			// The other merchant's configuration is untouched.
			const foreign = await MerchantSettings.findOne({ merchantId: other.merchant._id }).lean();
			expect(foreign.captureMode).toBe('auto');
		});

		it.each([['user'], ['user2']])('is forbidden for merchant user %s, also on the own merchant', async (who) => {
			const res = await asUser(team[who]).patch(settingsUrl(team.merchant._id)).send({ captureMode: 'manual' });

			expect(res.status).toBe(403);
			expect((await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean()).captureMode).toBe('auto');
		});

		it('never lets a merchant user change the configuration of another merchant', async () => {
			const res = await asUser(team.user).patch(settingsUrl(other.merchant._id)).send({ captureMode: 'manual' });

			expect(res.status).toBe(403);
			expect((await MerchantSettings.findOne({ merchantId: other.merchant._id }).lean()).captureMode).toBe('auto');
		});

		it('reserves pricing for staff', async () => {
			const byMerchantUser = await asUser(team.user)
				.patch(settingsUrl(team.merchant._id))
				.send({ pricing: { platformFeeBps: 0 } });
			expect(byMerchantUser.status).toBe(403);
			expect((await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean()).pricing.platformFeeBps).toBe(
				25
			);

			const byAdmin = await asUser(admin)
				.patch(settingsUrl(team.merchant._id))
				.send({ pricing: { platformFeeBps: 40, platformFeeFixed: 300 } });
			expect(byAdmin.status).toBe(200);
			expect(byAdmin.body.data.pricing).toEqual({ platformFeeBps: 40, platformFeeFixed: 300 });
		});

		it('refuses values that are inconsistent once merged (422 UNPROCESSABLE)', async () => {
			const limits = await asUser(admin)
				.patch(settingsUrl(team.merchant._id))
				.send({ limits: { minAmount: 60000000 } });
			expect(limits.status).toBe(422);
			expect(limits.body.error).toMatchObject({
				code: 'UNPROCESSABLE',
				details: { issues: [{ path: 'limits.minAmount' }] },
			});

			const stored = await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean();
			expect(stored.limits).toEqual({ minAmount: 100, maxAmount: 50000000 });
		});

		it('refuses the retired routing settings and paymentsEnabled (routing is manual; the acquirer list decides)', async () => {
			for (const body of [
				{ routing: { enabledGateways: ['sim_bravo'] } },
				{ routing: { defaultStrategy: 'PRIORITY' } },
				{ routing: { weights: { cost: 60 } } },
				{ paymentsEnabled: false },
			]) {
				const res = await asUser(admin).patch(settingsUrl(team.merchant._id)).send(body);
				expect(res.status).toBe(400);
				expect(res.body.error.code).toBe('VALIDATION_ERROR');
			}
		});

		it('validates types and ranges (floats, out of range, unknown keys)', async () => {
			const cases = [
				{ limits: { minAmount: 10.5 } },
				{ limits: { maxAmount: 0 } },
				{ routing: { maxAttempts: 4 } },
				{ captureMode: 'later' },
				{ defaultCurrency: 'EUR' },
				{ merchantId: other.merchant._id },
				{},
			];
			for (const body of cases) {
				const res = await asUser(admin).patch(settingsUrl(team.merchant._id)).send(body);
				expect(res.status).toBe(400);
				expect(res.body.error.code).toBe('VALIDATION_ERROR');
			}
		});

		it('keeps the configuration consistent under concurrent partial updates', async () => {
			// Each change is valid on its own; together they would leave minAmount > maxAmount.
			const [raiseMin, lowerMax] = await Promise.all([
				asUser(admin)
					.patch(settingsUrl(team.merchant._id))
					.send({ limits: { minAmount: 4000000 } }),
				asUser(admin)
					.patch(settingsUrl(team.merchant._id))
					.send({ limits: { maxAmount: 1000000 } }),
			]);

			expect([raiseMin.status, lowerMax.status].sort()).toEqual([200, 422]);
			const stored = await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean();
			expect(stored.limits.minAmount).toBeLessThanOrEqual(stored.limits.maxAmount);
		});
	});

	describe('migratePaymentsEnabled (boot)', () => {
		it('renames allowPayin and keeps its value, a stored false above all; idempotent', async () => {
			const settings = MerchantSettings.collection;
			const third = await createMerchantWithTeam();
			await settings.updateOne(
				{ merchantId: team.merchant._id },
				{ $set: { allowPayin: false }, $unset: { paymentsEnabled: '' } }
			);
			await settings.updateOne(
				{ merchantId: other.merchant._id },
				{ $set: { allowPayin: true }, $unset: { paymentsEnabled: '' } }
			);
			await settings.updateOne({ merchantId: third.merchant._id }, { $set: { paymentsEnabled: false } });

			expect(await migratePaymentsEnabled()).toEqual({ settingsRenamed: 2 });
			const enabled = async (merchantId) => (await settings.findOne({ merchantId })).paymentsEnabled;
			expect(await enabled(team.merchant._id)).toBe(false);
			expect(await enabled(other.merchant._id)).toBe(true);
			expect(await enabled(third.merchant._id)).toBe(false);
			expect(await settings.countDocuments({ allowPayin: { $exists: true } })).toBe(0);

			const read = await asUser(admin).get(`/core/merchants/${team.merchant._id}/acquirers`);
			expect(read.body.data.paymentsEnabled).toBe(false);
			expect(await migratePaymentsEnabled()).toEqual({ settingsRenamed: 0 });
		});
	});
});
