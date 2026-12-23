const { DEFAULT_PAYMENT_METHODS, ensureDefaultPaymentMethods } = require('./defaults.js');
const { sniffLogoType } = require('./logo.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	asUser,
	api,
	bearer,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const GatewayServices = require('../../database/models/gatewayServices.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const PaymentMethod = require('../../database/models/paymentMethod.js');
const { ActivityActions } = require('../../types/activityActions.js');

const BASE = '/core/payment-methods';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const WEBP = Buffer.concat([
	Buffer.from('RIFF', 'ascii'),
	Buffer.from([0x40, 0, 0, 0]),
	Buffer.from('WEBPVP8 ', 'ascii'),
	Buffer.alloc(52, 3),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

/** Reads a binary response body into a Buffer (supertest leaves images unparsed otherwise). */
const binary = (req) =>
	req.buffer(true).parse((res, callback) => {
		const chunks = [];
		res.on('data', (chunk) => chunks.push(chunk));
		res.on('end', () => callback(null, Buffer.concat(chunks)));
	});

describe('payment-method masters (/core/payment-methods/:kind)', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;

	beforeEach(async () => {
		await clearTestDb();
		[admin, superAdmin, team] = await Promise.all([createAdmin(), createSuperAdmin(), createMerchantWithTeam()]);
	});

	describe('roles', () => {
		it('refuses merchant users on every endpoint (403) and unauthenticated callers (401)', async () => {
			const stored = await PaymentMethod.create({ kind: 'banks', code: 'TESTBANK', name: 'Test Bank' });
			const merchant = asUser(team.user);
			const responses = await Promise.all([
				merchant.get(`${BASE}/banks`),
				merchant.get(`${BASE}/banks/options`),
				merchant.get(`${BASE}/banks/${stored._id}`),
				merchant.post(`${BASE}/banks`).send({ code: 'OTHER', name: 'Other' }),
				merchant.patch(`${BASE}/banks/${stored._id}`).send({ active: false }),
				merchant.get(`${BASE}/banks/${stored._id}/logo`),
				merchant.put(`${BASE}/banks/${stored._id}/logo`).attach('logo', PNG, 'logo.png'),
				merchant.delete(`${BASE}/banks/${stored._id}/logo`),
			]);
			for (const res of responses) {
				expect(res.status).toBe(403);
				expect(res.body.error.code).toBe('FORBIDDEN');
			}
			expect((await api().get(`${BASE}/banks`)).status).toBe(401);
			expect(await PaymentMethod.countDocuments({})).toBe(1);
		});

		it('lets admins and super admins read and write', async () => {
			const created = await asUser(admin).post(`${BASE}/wallets`).send({ code: 'mywallet', name: 'My Wallet' });
			expect(created.status).toBe(201);
			const updated = await asUser(superAdmin)
				.patch(`${BASE}/wallets/${created.body.data.id}`)
				.send({ name: 'My Wallet 2' });
			expect(updated.status).toBe(200);
			expect(updated.body.data.createdBy).toBe(admin._id);
			expect(updated.body.data.updatedBy).toBe(superAdmin._id);
		});
	});

	describe('POST', () => {
		it('creates a bank: trimmed, upper-case code, defaults, activity entry, exact resource shape', async () => {
			const res = await asUser(admin)
				.post(`${BASE}/banks`)
				.send({ code: '  new-bank.1_x ', name: '  New Bank  ', popular: true });
			expect(res.status).toBe(201);
			expect(res.body.data).toEqual({
				id: expect.stringMatching(/^pm_[0-9A-Za-z]{22}$/),
				kind: 'banks',
				code: 'NEW-BANK.1_X',
				name: 'New Bank',
				active: true,
				cardType: null,
				popular: true,
				hasLogo: false,
				createdBy: admin._id,
				updatedBy: admin._id,
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
			});
			const activity = await ActivityLog.findOne({ action: ActivityActions.PAYMENT_METHOD_CREATED }).lean();
			expect(activity).toMatchObject({ resourceType: 'PaymentMethod', resourceId: res.body.data.id, merchantId: null });
		});

		it('requires cardType on cards and refuses it (and popular) elsewhere, with one issue per field', async () => {
			const noType = await asUser(admin).post(`${BASE}/cards`).send({ code: 'DINERS', name: 'Diners' });
			expect(noType.status).toBe(400);
			expect(noType.body.error.details.issues.map((issue) => issue.path)).toEqual(['cardType']);

			const badType = await asUser(admin)
				.post(`${BASE}/cards`)
				.send({ code: 'DINERS', name: 'Diners', cardType: 'PREPAID' });
			expect(badType.body.error.details.issues.map((issue) => issue.path)).toEqual(['cardType']);

			const lower = await asUser(admin)
				.post(`${BASE}/cards`)
				.send({ code: 'DINERS', name: 'Diners', cardType: 'credit' });
			expect(lower.status).toBe(201);
			expect(lower.body.data).toMatchObject({ cardType: 'CREDIT', popular: false });

			const upi = await asUser(admin)
				.post(`${BASE}/upi`)
				.send({ code: 'APP', name: 'App', cardType: 'CREDIT', popular: true });
			expect(upi.status).toBe(400);
			expect(upi.body.error.details.issues.map((issue) => issue.path).sort()).toEqual(['cardType', 'popular']);
		});

		it('validates code and name', async () => {
			const res = await asUser(admin).post(`${BASE}/upi`).send({ code: 'bad code!', name: 'Name {x}', extra: 1 });
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(res.body.error.details.issues.map((issue) => issue.path).sort()).toEqual(['code', 'extra', 'name']);

			const long = await asUser(admin)
				.post(`${BASE}/upi`)
				.send({ code: 'A'.repeat(41), name: 'N'.repeat(101) });
			expect(long.body.error.details.issues.map((issue) => issue.path).sort()).toEqual(['code', 'name']);

			const empty = await asUser(admin).post(`${BASE}/upi`).send({ code: '', name: '' });
			expect(empty.body.error.details.issues.map((issue) => issue.path).sort()).toEqual(['code', 'name']);
		});

		it('refuses an unknown kind (400)', async () => {
			const res = await asUser(admin).post(`${BASE}/coupons`).send({ code: 'X', name: 'X' });
			expect(res.status).toBe(400);
			expect(res.body.error.details.issues[0].path).toBe('kind');
		});

		it('keeps codes unique per kind (any case) and per code + cardType for cards', async () => {
			expect((await asUser(admin).post(`${BASE}/banks`).send({ code: 'ABC', name: 'A' })).status).toBe(201);
			const duplicate = await asUser(admin).post(`${BASE}/banks`).send({ code: 'abc', name: 'B' });
			expect(duplicate.status).toBe(409);
			expect(duplicate.body.error.code).toBe('PAYMENT_METHOD_ALREADY_EXISTS');
			// The same code in another kind is fine.
			expect((await asUser(admin).post(`${BASE}/wallets`).send({ code: 'ABC', name: 'A' })).status).toBe(201);

			expect(
				(await asUser(admin).post(`${BASE}/cards`).send({ code: 'NET', name: 'Net', cardType: 'CREDIT' })).status
			).toBe(201);
			expect(
				(await asUser(admin).post(`${BASE}/cards`).send({ code: 'NET', name: 'Net', cardType: 'DEBIT' })).status
			).toBe(201);
			const sameCard = await asUser(admin).post(`${BASE}/cards`).send({ code: 'NET', name: 'Net', cardType: 'DEBIT' });
			expect(sameCard.status).toBe(409);
			expect(sameCard.body.error.details).toEqual({ kind: 'cards', code: 'NET', cardType: 'DEBIT' });
		});
	});

	describe('GET list, options and one entry', () => {
		beforeEach(async () => {
			await ensureDefaultPaymentMethods();
		});

		it('paginates one kind, sorted by name by default, with search (literal), active and cardType filters', async () => {
			const banks = await asUser(admin).get(`${BASE}/banks?limit=5`);
			expect(banks.status).toBe(200);
			expect(banks.body.data).toHaveLength(5);
			expect(banks.body.data.every((row) => row.kind === 'banks')).toBe(true);
			const names = banks.body.data.map((row) => row.name);
			expect(names).toEqual([...names].sort());
			expect(banks.body.pagination.totalItems).toBe(DEFAULT_PAYMENT_METHODS.filter((m) => m.kind === 'banks').length);
			expect(banks.body.data[0]).not.toHaveProperty('logo');
			expect(banks.body.data[0]).not.toHaveProperty('defaultKey');

			const search = await asUser(admin).get(`${BASE}/banks?search=hdfc`);
			expect(search.body.data.map((row) => row.code)).toEqual(['HDFC']);
			const byName = await asUser(admin).get(`${BASE}/banks?search=${encodeURIComponent('of india')}`);
			expect(byName.body.data.map((row) => row.code).sort()).toEqual(['BOI', 'CBI', 'SBI', 'UNION']);
			const regex = await asUser(admin).get(`${BASE}/banks?search=${encodeURIComponent('.*')}`);
			expect(regex.body.data).toEqual([]);

			const debit = await asUser(admin).get(`${BASE}/cards?cardType=debit&sort=-code`);
			expect(debit.body.data.map((row) => row.code)).toEqual(['VISA', 'RUPAY', 'MASTERCARD']);

			await PaymentMethod.updateOne({ kind: 'banks', code: 'UCO' }, { $set: { active: false } });
			const inactive = await asUser(admin).get(`${BASE}/banks?active=false`);
			expect(inactive.body.data.map((row) => row.code)).toEqual(['UCO']);

			const badSort = await asUser(admin).get(`${BASE}/banks?sort=popular`);
			expect(badSort.status).toBe(400);
		});

		it('lists active options sorted by name, with cardType for cards and popular for banks', async () => {
			await PaymentMethod.updateOne({ kind: 'wallets', code: 'JIOMONEY' }, { $set: { active: false } });
			const wallets = await asUser(admin).get(`${BASE}/wallets/options`);
			expect(wallets.status).toBe(200);
			expect(wallets.body.pagination).toBeUndefined();
			expect(wallets.body.data.map((row) => row.code)).not.toContain('JIOMONEY');
			expect(wallets.body.data[0]).toEqual({ code: expect.any(String), name: expect.any(String) });
			const names = wallets.body.data.map((row) => row.name);
			expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));

			const cards = await asUser(admin).get(`${BASE}/cards/options`);
			expect(cards.body.data).toContainEqual({ code: 'AMEX', name: 'American Express', cardType: 'CREDIT' });
			const banks = await asUser(admin).get(`${BASE}/banks/options`);
			expect(banks.body.data).toContainEqual({ code: 'HDFC', name: 'HDFC Bank', popular: true });
			expect(banks.body.data.filter((row) => row.popular)).toHaveLength(6);
		});

		it('gets one entry; an id of another kind or an unknown id is a 404, a malformed id a 400', async () => {
			const hdfc = await PaymentMethod.findOne({ kind: 'banks', code: 'HDFC' }).lean();
			const res = await asUser(admin).get(`${BASE}/banks/${hdfc._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data.code).toBe('HDFC');
			expect((await asUser(admin).get(`${BASE}/wallets/${hdfc._id}`)).status).toBe(404);
			expect((await asUser(admin).get(`${BASE}/banks/pm_unknown00000000000000`)).body.error.details).toEqual({
				resource: 'PaymentMethod',
				id: 'pm_unknown00000000000000',
			});
			expect((await asUser(admin).get(`${BASE}/banks/not-an-id`)).status).toBe(400);
		});
	});

	describe('PATCH', () => {
		it('updates fields, deactivates, records the changed fields', async () => {
			const created = await asUser(admin).post(`${BASE}/banks`).send({ code: 'XB', name: 'X Bank' });
			const id = created.body.data.id;
			const res = await asUser(admin).patch(`${BASE}/banks/${id}`).send({ active: false, popular: true, name: 'X' });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ active: false, popular: true, name: 'X', code: 'XB' });
			const activity = await ActivityLog.findOne({ action: ActivityActions.PAYMENT_METHOD_UPDATED }).lean();
			expect(activity.changes).toEqual({
				before: { name: 'X Bank', active: true, popular: false },
				after: { name: 'X', active: false, popular: true },
			});
			const empty = await asUser(admin).patch(`${BASE}/banks/${id}`).send({});
			expect(empty.status).toBe(400);
			const forbidden = await asUser(admin).patch(`${BASE}/banks/${id}`).send({ cardType: 'DEBIT' });
			expect(forbidden.body.error.details.issues[0].path).toBe('cardType');
		});

		it('refuses a rename onto a taken code (409) and changes a card type', async () => {
			const one = await asUser(admin).post(`${BASE}/cards`).send({ code: 'C1', name: 'C', cardType: 'CREDIT' });
			await asUser(admin).post(`${BASE}/cards`).send({ code: 'C1', name: 'C', cardType: 'DEBIT' });
			const clash = await asUser(admin).patch(`${BASE}/cards/${one.body.data.id}`).send({ cardType: 'DEBIT' });
			expect(clash.status).toBe(409);
			expect(clash.body.error.code).toBe('PAYMENT_METHOD_ALREADY_EXISTS');
			const renamed = await asUser(admin).patch(`${BASE}/cards/${one.body.data.id}`).send({ code: 'C2' });
			expect(renamed.status).toBe(200);
			expect(renamed.body.data.code).toBe('C2');
		});

		it('refuses renaming a bank or wallet that gateway services or merchant payment methods use (409 PAYMENT_METHOD_IN_USE)', async () => {
			const bank = await asUser(admin).post(`${BASE}/banks`).send({ code: 'USEDBANK', name: 'Used' });
			const wallet = await asUser(admin).post(`${BASE}/wallets`).send({ code: 'USEDWALLET', name: 'Used' });
			await GatewayServices.create({
				gatewayCode: 'razorpay',
				banks: [{ code: 'USEDBANK', selected: false }],
			});
			await MerchantSettings.updateOne(
				{ merchantId: team.merchant._id },
				{ $set: { 'paymentMethods.wallet.wallets': ['USEDWALLET'] } }
			);

			const bankRename = await asUser(admin).patch(`${BASE}/banks/${bank.body.data.id}`).send({ code: 'NEWCODE' });
			expect(bankRename.status).toBe(409);
			expect(bankRename.body.error.code).toBe('PAYMENT_METHOD_IN_USE');
			expect(bankRename.body.error.details).toEqual({
				kind: 'banks',
				code: 'USEDBANK',
				gatewayCodes: ['razorpay'],
				merchantIds: [],
			});
			const walletRename = await asUser(admin).patch(`${BASE}/wallets/${wallet.body.data.id}`).send({ code: 'NEW' });
			expect(walletRename.status).toBe(409);
			expect(walletRename.body.error.details.merchantIds).toEqual([team.merchant._id]);

			// Deactivating and renaming the name stay allowed; so does "renaming" to the same code.
			const deactivate = await asUser(admin)
				.patch(`${BASE}/banks/${bank.body.data.id}`)
				.send({ active: false, name: 'Old', code: 'usedbank' });
			expect(deactivate.status).toBe(200);

			// A card or UPI code is never referenced: renames are free.
			const upi = await asUser(admin).post(`${BASE}/upi`).send({ code: 'USEDBANK', name: 'Same code, other kind' });
			expect((await asUser(admin).patch(`${BASE}/upi/${upi.body.data.id}`).send({ code: 'X' })).status).toBe(200);
		});
	});

	describe('logo', () => {
		let id;
		beforeEach(async () => {
			id = (await asUser(admin).post(`${BASE}/wallets`).send({ code: 'LOGOW', name: 'Logo Wallet' })).body.data.id;
		});

		it('sniffs png, jpeg and webp from the bytes, never svg', () => {
			expect(sniffLogoType(PNG)).toBe('image/png');
			expect(sniffLogoType(JPEG)).toBe('image/jpeg');
			expect(sniffLogoType(WEBP)).toBe('image/webp');
			expect(sniffLogoType(SVG)).toBeNull();
			expect(sniffLogoType(Buffer.from('RIFF0000WAVE'))).toBeNull();
			expect(sniffLogoType(Buffer.alloc(0))).toBeNull();
		});

		it('stores a logo, serves its bytes with the sniffed type, replaces and removes it', async () => {
			// The client's content type is ignored: the bytes say jpeg.
			const put = await asUser(admin)
				.put(`${BASE}/wallets/${id}/logo`)
				.attach('logo', JPEG, { filename: 'logo.png', contentType: 'image/png' });
			expect(put.status).toBe(200);
			expect(put.body.data).toMatchObject({ id, hasLogo: true });
			expect(put.body.data).not.toHaveProperty('logo');

			const get = await binary(api().get(`${BASE}/wallets/${id}/logo`).set('Authorization', bearer(admin)));
			expect(get.status).toBe(200);
			expect(get.headers['content-type']).toBe('image/jpeg');
			expect(get.headers['x-content-type-options']).toBe('nosniff');
			expect(Buffer.compare(get.body, JPEG)).toBe(0);

			await asUser(superAdmin).put(`${BASE}/wallets/${id}/logo`).attach('logo', WEBP, 'logo.webp');
			const webp = await binary(api().get(`${BASE}/wallets/${id}/logo`).set('Authorization', bearer(admin)));
			expect(webp.headers['content-type']).toBe('image/webp');

			const list = await asUser(admin).get(`${BASE}/wallets?search=LOGOW`);
			expect(list.body.data[0].hasLogo).toBe(true);
			expect(list.body.data[0]).not.toHaveProperty('logo');

			const removed = await asUser(admin).delete(`${BASE}/wallets/${id}/logo`);
			expect(removed.status).toBe(200);
			expect(removed.body.data.hasLogo).toBe(false);
			const gone = await asUser(admin).get(`${BASE}/wallets/${id}/logo`);
			expect(gone.status).toBe(404);
			expect(gone.body.error.details.resource).toBe('PaymentMethodLogo');
			// Removing again is harmless.
			expect((await asUser(admin).delete(`${BASE}/wallets/${id}/logo`)).status).toBe(200);

			const actions = (await ActivityLog.find({ resourceId: id }).sort({ createdAt: 1 }).lean()).map((a) => a.action);
			expect(actions.filter((action) => action === ActivityActions.PAYMENT_METHOD_LOGO_UPDATED)).toHaveLength(2);
			expect(actions.filter((action) => action === ActivityActions.PAYMENT_METHOD_LOGO_REMOVED)).toHaveLength(1);
		});

		it('refuses svg and other non-images (400 on logo), a missing file, a wrong field and a second file', async () => {
			const svg = await asUser(admin)
				.put(`${BASE}/wallets/${id}/logo`)
				.attach('logo', SVG, { filename: 'logo.svg', contentType: 'image/svg+xml' });
			expect(svg.status).toBe(400);
			expect(svg.body.error.code).toBe('VALIDATION_ERROR');
			expect(svg.body.error.details.issues[0].path).toBe('logo');

			const text = await asUser(admin).put(`${BASE}/wallets/${id}/logo`).attach('logo', Buffer.from('hello'), 'a.png');
			expect(text.status).toBe(400);

			const missing = await asUser(admin).put(`${BASE}/wallets/${id}/logo`).send({});
			expect(missing.status).toBe(400);
			expect(missing.body.error.details.issues[0].path).toBe('logo');

			const wrongField = await asUser(admin).put(`${BASE}/wallets/${id}/logo`).attach('image', PNG, 'a.png');
			expect(wrongField.status).toBe(400);
			expect(wrongField.body.error.details.issues[0].path).toBe('logo');

			const twoFiles = await asUser(admin)
				.put(`${BASE}/wallets/${id}/logo`)
				.attach('logo', PNG, 'a.png')
				.attach('logo', PNG, 'b.png');
			expect(twoFiles.status).toBe(400);

			expect((await PaymentMethod.findById(id).lean()).hasLogo).toBe(false);
		});

		it('refuses a logo over 200 KB (413 PAYLOAD_TOO_LARGE) and accepts exactly 200 KB', async () => {
			const tooBig = Buffer.concat([PNG, Buffer.alloc(200 * 1024 - PNG.length + 1)]);
			const res = await asUser(admin).put(`${BASE}/wallets/${id}/logo`).attach('logo', tooBig, 'big.png');
			expect(res.status).toBe(413);
			expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');

			const limit = Buffer.concat([PNG, Buffer.alloc(200 * 1024 - PNG.length)]);
			expect((await asUser(admin).put(`${BASE}/wallets/${id}/logo`).attach('logo', limit, 'ok.png')).status).toBe(200);
		});

		it('answers 404 for a logo of an unknown entry', async () => {
			const res = await asUser(admin).put(`${BASE}/banks/${id}/logo`).attach('logo', PNG, 'a.png');
			expect(res.status).toBe(404);
		});
	});

	describe('defaults', () => {
		it('seeds every kind insert-only: admin edits, renames and deactivations survive a re-seed', async () => {
			const inserted = await ensureDefaultPaymentMethods();
			expect(inserted).toBe(DEFAULT_PAYMENT_METHODS.length);
			const counts = Object.fromEntries(
				await Promise.all(
					['cards', 'upi', 'banks', 'wallets'].map(async (kind) => [kind, await PaymentMethod.countDocuments({ kind })])
				)
			);
			expect(counts.cards).toBe(7);
			expect(counts.upi).toBeGreaterThanOrEqual(5);
			expect(counts.banks).toBeGreaterThanOrEqual(20);
			expect(counts.wallets).toBeGreaterThanOrEqual(6);
			expect(await PaymentMethod.countDocuments({ kind: 'banks', popular: true })).toBe(6);
			expect(await PaymentMethod.countDocuments({ kind: 'cards', code: 'AMEX' })).toBe(1);

			const hdfc = await PaymentMethod.findOne({ kind: 'banks', code: 'HDFC' }).lean();
			await asUser(admin).patch(`${BASE}/banks/${hdfc._id}`).send({ name: 'Edited', active: false });
			const sbi = await PaymentMethod.findOne({ kind: 'banks', code: 'SBI' }).lean();
			await asUser(admin).patch(`${BASE}/banks/${sbi._id}`).send({ code: 'SBIN' });

			expect(await ensureDefaultPaymentMethods()).toBe(0);
			expect(await PaymentMethod.findById(hdfc._id).lean()).toMatchObject({ name: 'Edited', active: false });
			expect(await PaymentMethod.countDocuments({ kind: 'banks', code: 'SBI' })).toBe(0);
			expect(await PaymentMethod.countDocuments({})).toBe(DEFAULT_PAYMENT_METHODS.length);
		});

		it('leaves an entry an admin created with a default code alone', async () => {
			await asUser(admin).post(`${BASE}/upi`).send({ code: 'BHIM', name: 'Mine' });
			await ensureDefaultPaymentMethods();
			const bhim = await PaymentMethod.find({ kind: 'upi', code: 'BHIM' }).lean();
			expect(bhim).toHaveLength(1);
			expect(bhim[0].name).toBe('Mine');
		});
	});
});
