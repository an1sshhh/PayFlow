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

		it.each([['owner'], ['developer'], ['analyst']])('is forbidden for the %s role', async (role) => {
			const res = await asUser(team[role]).get('/core/merchants');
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
			owner: { email: 'chef@delta.example', name: 'Dev Mehta', password: 'Str0ng!Passw0rd' },
		};

		it('creates the merchant with settings and its first owner', async () => {
			const res = await asUser(admin).post('/core/merchants').send(BODY);

			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				id: expect.stringMatching(/^mer_/),
				name: 'Delta Diner',
				slug: 'delta-diner',
				contactEmail: 'billing@delta.example',
				legalName: 'Delta Diner Private Limited',
				businessType: null,
				status: 'ACTIVE',
				settings: { merchantId: res.body.data.id, captureMode: 'auto', limits: { minAmount: 100 } },
			});

			const owner = await User.findOne({ email: 'chef@delta.example' }).lean();
			expect(owner).toMatchObject({ role: Roles.OWNER, merchantId: res.body.data.id, createdBy: admin._id });
			const login = await api()
				.post('/core/auth/login')
				.send({ email: 'chef@delta.example', password: 'Str0ng!Passw0rd' });
			expect(login.status).toBe(200);

			const actions = (await ActivityLog.find({ merchantId: res.body.data.id }).lean()).map((entry) => entry.action);
			expect(actions).toEqual(expect.arrayContaining([ActivityActions.MERCHANT_CREATED, ActivityActions.USER_CREATED]));
			expect(JSON.stringify(await ActivityLog.find().lean())).not.toContain('Str0ng!Passw0rd');
		});

		it('creates a merchant without an owner and suffixes a slug that is taken', async () => {
			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ name: 'Alpha Traders', contactEmail: 'second@alpha.example' });

			expect(res.status).toBe(201);
			expect(res.body.data.slug).toBe('alpha-traders-2');
			expect(await User.countDocuments({ merchantId: res.body.data.id })).toBe(0);
		});

		it('answers 409 EMAIL_ALREADY_EXISTS when the owner email is taken and creates nothing', async () => {
			const before = await Merchant.countDocuments();

			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ ...BODY, owner: { ...BODY.owner, email: team.owner.email } });

			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
			expect(await Merchant.countDocuments()).toBe(before);
			expect(await MerchantSettings.countDocuments()).toBe(before);
		});

		it('validates the body', async () => {
			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ name: 'D', slug: 'mine', owner: { email: 'x@delta.example', name: 'X', password: 'weak' } });

			expect(res.status).toBe(400);
			expect(res.body.error.details.issues.map((issue) => issue.path)).toEqual(
				expect.arrayContaining(['name', 'contactEmail', 'owner.password', 'slug'])
			);
		});

		it('is forbidden for an owner', async () => {
			const res = await asUser(team.owner).post('/core/merchants').send(BODY);
			expect(res.status).toBe(403);
			expect(await Merchant.countDocuments({ slug: 'delta-diner' })).toBe(0);
		});
	});

	describe('GET /core/merchants/:merchantId', () => {
		it.each([['owner'], ['developer'], ['analyst']])(
			'returns the own merchant with settings to the %s',
			async (role) => {
				const res = await asUser(team[role]).get(`/core/merchants/${team.merchant._id}`);

				expect(res.status).toBe(200);
				expect(res.body.data).toMatchObject({
					id: team.merchant._id,
					slug: 'alpha-traders',
					settings: { merchantId: team.merchant._id, routing: { defaultStrategy: 'SUCCESS_RATE' } },
				});
			}
		);

		it('never shows another merchant to a merchant user', async () => {
			for (const role of ['owner', 'developer', 'analyst']) {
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
		it('lets the owner update the profile and records the change', async () => {
			const res = await asUser(team.owner)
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
				actor: { id: team.owner._id, role: 'owner' },
				changes: {
					before: { name: 'Alpha Traders', website: null, businessType: null },
					after: { name: 'Alpha Traders Ltd', website: 'https://alpha.example', businessType: 'retail' },
				},
			});
		});

		it('clears an optional field with an empty string', async () => {
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { website: 'https://alpha.example' } });

			const res = await asUser(team.owner).patch(`/core/merchants/${team.merchant._id}`).send({ website: '' });

			expect(res.status).toBe(200);
			expect(res.body.data.website).toBeNull();
		});

		it.each([['developer'], ['analyst']])('is forbidden for the %s role', async (role) => {
			const res = await asUser(team[role]).patch(`/core/merchants/${team.merchant._id}`).send({ name: 'Hacked' });

			expect(res.status).toBe(403);
			expect((await Merchant.findById(team.merchant._id).lean()).name).toBe('Alpha Traders');
		});

		it('never lets an owner change another merchant', async () => {
			const res = await asUser(team.owner).patch(`/core/merchants/${other.merchant._id}`).send({ name: 'Hacked' });

			expect(res.status).toBe(403);
			expect((await Merchant.findById(other.merchant._id).lean()).name).toBe('Beta Books');
		});

		it('rejects an empty body, unknown fields and fields that cannot be changed', async () => {
			const empty = await asUser(team.owner).patch(`/core/merchants/${team.merchant._id}`).send({});
			expect(empty.status).toBe(400);

			const forbiddenFields = await asUser(team.owner)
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
			const before = await asUser(team.owner).get('/core/auth/me');
			expect(before.status).toBe(200);

			const suspend = await asUser(admin)
				.patch(`/core/merchants/${team.merchant._id}/status`)
				.send({ status: 'SUSPENDED', reason: 'Chargeback review' });
			expect(suspend.status).toBe(200);
			expect(suspend.body.data.status).toBe('SUSPENDED');

			const during = await asUser(team.owner).get('/core/auth/me');
			expect(during.status).toBe(403);
			expect(during.body.error.code).toBe('MERCHANT_SUSPENDED');
			const login = await api().post('/core/auth/login').send({ email: team.owner.email, password: DEFAULT_PASSWORD });
			expect(login.status).toBe(403);
			// The other merchant is not affected.
			expect((await asUser(other.owner).get('/core/auth/me')).status).toBe(200);

			const activate = await asUser(admin)
				.patch(`/core/merchants/${team.merchant._id}/status`)
				.send({ status: 'ACTIVE' });
			expect(activate.body.data.status).toBe('ACTIVE');
			expect((await asUser(team.owner).get('/core/auth/me')).status).toBe(200);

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

		it('is forbidden for an owner, also on the own merchant', async () => {
			const res = await asUser(team.owner)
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
		it('returns the payment configuration to every role of the merchant', async () => {
			for (const role of ['owner', 'developer', 'analyst']) {
				const res = await asUser(team[role]).get(`/core/merchants/${team.merchant._id}/settings`);
				expect(res.status).toBe(200);
				expect(res.body.data).toMatchObject({
					id: expect.stringMatching(/^mset_/),
					merchantId: team.merchant._id,
					defaultCurrency: 'INR',
					captureMode: 'auto',
					routing: {
						defaultStrategy: 'SUCCESS_RATE',
						weights: { successRate: 50, cost: 30, latency: 10, priority: 10 },
						enabledGateways: [],
						fallbackEnabled: true,
						maxAttempts: 3,
					},
					pricing: { platformFeeBps: 25, platformFeeFixed: 0 },
					limits: { minAmount: 100, maxAmount: 50000000 },
				});
			}
		});

		it('creates the defaults for a merchant that has no settings document yet', async () => {
			await MerchantSettings.deleteOne({ merchantId: team.merchant._id });

			const res = await asUser(team.owner).get(`/core/merchants/${team.merchant._id}/settings`);

			expect(res.status).toBe(200);
			expect(res.body.data.merchantId).toBe(team.merchant._id);
			expect(await MerchantSettings.countDocuments({ merchantId: team.merchant._id })).toBe(1);
		});

		it('is closed to users of another merchant and 404 for an unknown merchant', async () => {
			const foreign = await asUser(team.analyst).get(`/core/merchants/${other.merchant._id}/settings`);
			expect(foreign.status).toBe(403);

			const missing = await asUser(admin).get('/core/merchants/mer_doesNotExist0000000001/settings');
			expect(missing.status).toBe(404);
		});
	});

	describe('PATCH /core/merchants/:merchantId/settings', () => {
		const settingsUrl = (merchantId) => `/core/merchants/${merchantId}/settings`;

		it('lets the owner change the payment configuration, merging nested objects', async () => {
			await createGateways();

			const res = await asUser(team.owner)
				.patch(settingsUrl(team.merchant._id))
				.send({
					captureMode: 'manual',
					routing: {
						defaultStrategy: 'LOWEST_COST',
						weights: { cost: 60 },
						enabledGateways: ['sim_bravo', 'sim_alpha'],
						maxAttempts: 2,
					},
					limits: { maxAmount: 2500000 },
				});

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				captureMode: 'manual',
				defaultCurrency: 'INR',
				routing: {
					defaultStrategy: 'LOWEST_COST',
					weights: { successRate: 50, cost: 60, latency: 10, priority: 10 },
					enabledGateways: ['sim_bravo', 'sim_alpha'],
					fallbackEnabled: true,
					maxAttempts: 2,
				},
				limits: { minAmount: 100, maxAmount: 2500000 },
				pricing: { platformFeeBps: 25 },
				updatedBy: team.owner._id,
			});

			const stored = await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean();
			expect(stored.routing.weights).toEqual({ successRate: 50, cost: 60, latency: 10, priority: 10 });

			const entry = await ActivityLog.findOne({ action: ActivityActions.MERCHANT_SETTINGS_UPDATED }).lean();
			expect(entry).toMatchObject({
				merchantId: team.merchant._id,
				resourceType: 'MerchantSettings',
				changes: {
					before: {
						captureMode: 'auto',
						routing: { weights: { cost: 30 }, maxAttempts: 3 },
						limits: { maxAmount: 50000000 },
					},
					after: {
						captureMode: 'manual',
						routing: { weights: { cost: 60 }, maxAttempts: 2 },
						limits: { maxAmount: 2500000 },
					},
				},
			});

			// The other merchant's configuration is untouched.
			const foreign = await MerchantSettings.findOne({ merchantId: other.merchant._id }).lean();
			expect(foreign.captureMode).toBe('auto');
		});

		it.each([['developer'], ['analyst']])('is forbidden for the %s role', async (role) => {
			const res = await asUser(team[role]).patch(settingsUrl(team.merchant._id)).send({ captureMode: 'manual' });

			expect(res.status).toBe(403);
			expect((await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean()).captureMode).toBe('auto');
		});

		it('never lets an owner change the configuration of another merchant', async () => {
			const res = await asUser(team.owner).patch(settingsUrl(other.merchant._id)).send({ captureMode: 'manual' });

			expect(res.status).toBe(403);
			expect((await MerchantSettings.findOne({ merchantId: other.merchant._id }).lean()).captureMode).toBe('auto');
		});

		it('reserves pricing for platform admins', async () => {
			const byOwner = await asUser(team.owner)
				.patch(settingsUrl(team.merchant._id))
				.send({ pricing: { platformFeeBps: 0 } });
			expect(byOwner.status).toBe(403);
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
			const limits = await asUser(team.owner)
				.patch(settingsUrl(team.merchant._id))
				.send({ limits: { minAmount: 60000000 } });
			expect(limits.status).toBe(422);
			expect(limits.body.error).toMatchObject({
				code: 'UNPROCESSABLE',
				details: { issues: [{ path: 'limits.minAmount' }] },
			});

			const weights = await asUser(team.owner)
				.patch(settingsUrl(team.merchant._id))
				.send({ routing: { weights: { successRate: 0, cost: 0, latency: 0, priority: 0 } } });
			expect(weights.status).toBe(422);
			expect(weights.body.error.details.issues[0].path).toBe('routing.weights');

			const stored = await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean();
			expect(stored.limits).toEqual({ minAmount: 100, maxAmount: 50000000 });
			expect(stored.routing.weights.successRate).toBe(50);
		});

		it('refuses gateways that do not exist', async () => {
			const invalidCode = await asUser(team.owner)
				.patch(settingsUrl(team.merchant._id))
				.send({ routing: { enabledGateways: ['paypal'] } });
			expect(invalidCode.status).toBe(400);

			// A valid code whose gateway document is missing.
			const missingGateway = await asUser(team.owner)
				.patch(settingsUrl(team.merchant._id))
				.send({ routing: { enabledGateways: ['sim_charlie'] } });
			expect(missingGateway.status).toBe(422);
			expect(missingGateway.body.error.details.issues[0].path).toBe('routing.enabledGateways');
		});

		it('validates types and ranges (floats, out of range, unknown keys)', async () => {
			const cases = [
				{ limits: { minAmount: 10.5 } },
				{ limits: { maxAmount: 0 } },
				{ routing: { maxAttempts: 4 } },
				{ routing: { weights: { cost: 101 } } },
				{ routing: { defaultStrategy: 'RANDOM' } },
				{ captureMode: 'later' },
				{ defaultCurrency: 'EUR' },
				{ merchantId: other.merchant._id },
				{},
			];
			for (const body of cases) {
				const res = await asUser(team.owner).patch(settingsUrl(team.merchant._id)).send(body);
				expect(res.status).toBe(400);
				expect(res.body.error.code).toBe('VALIDATION_ERROR');
			}
		});

		it('keeps the configuration consistent under concurrent partial updates', async () => {
			// Each change is valid on its own; together they would leave minAmount > maxAmount.
			const [raiseMin, lowerMax] = await Promise.all([
				asUser(team.owner)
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
});
