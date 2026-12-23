const service = require('./service.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	asUser,
	api,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const GatewayStatusMapping = require('../../database/models/gatewayStatusMapping.js');
const StatusCode = require('../../database/models/statusCode.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { systemContext } = require('../../shared/utils/context.js');
const { ActivityActions } = require('../../types/activityActions.js');

const BASE = '/core/status-codes';

const body = (overrides = {}) => ({
	code: 'DECLINED',
	description: 'Payment declined by the issuer',
	abbreviation: 'FAILED',
	message: 'Your bank declined the payment.',
	...overrides,
});

describe('status codes master (/core/status-codes)', () => {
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
			const stored = await StatusCode.create(body());
			const merchant = asUser(team.user);
			const responses = await Promise.all([
				merchant.get(BASE),
				merchant.get(`${BASE}/options`),
				merchant.get(`${BASE}/${stored._id}`),
				merchant.post(BASE).send(body({ code: 'OTHER' })),
				merchant.patch(`${BASE}/${stored._id}`).send({ active: false }),
			]);
			for (const res of responses) {
				expect(res.status).toBe(403);
				expect(res.body.error.code).toBe('FORBIDDEN');
			}
			expect((await api().get(BASE)).status).toBe(401);
			expect(await StatusCode.countDocuments({})).toBe(1);
		});

		it('lets admins and super admins read and write', async () => {
			const created = await asUser(admin).post(BASE).send(body());
			expect(created.status).toBe(201);
			const updated = await asUser(superAdmin).patch(`${BASE}/${created.body.data.id}`).send({ message: 'Changed' });
			expect(updated.status).toBe(200);
			expect(updated.body.data.updatedBy).toBe(superAdmin._id);
			expect(updated.body.data.createdBy).toBe(admin._id);
		});
	});

	describe('POST', () => {
		it('creates a status code: trimmed, code upper-case, active by default, activity entry', async () => {
			const res = await asUser(admin)
				.post(BASE)
				.send(body({ code: '  e-01.x_y ', description: '  Declined  ' }));
			expect(res.status).toBe(201);
			expect(res.body.data).toEqual({
				id: expect.stringMatching(/^sc_[0-9A-Za-z]{22}$/),
				code: 'E-01.X_Y',
				description: 'Declined',
				abbreviation: 'FAILED',
				message: 'Your bank declined the payment.',
				active: true,
				createdBy: admin._id,
				updatedBy: admin._id,
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
			});
			const activity = await ActivityLog.findOne({ action: ActivityActions.STATUS_CODE_CREATED }).lean();
			expect(activity).toMatchObject({
				resourceType: 'StatusCode',
				resourceId: res.body.data.id,
				merchantId: null,
				actor: { id: admin._id },
			});
		});

		it('accepts active: false on create', async () => {
			const res = await asUser(admin)
				.post(BASE)
				.send(body({ active: false }));
			expect(res.status).toBe(201);
			expect(res.body.data.active).toBe(false);
		});

		it('answers 400 VALIDATION_ERROR with an issue per field', async () => {
			const res = await asUser(admin).post(BASE).send({
				code: 'bad code!',
				description: 'has {braces}',
				abbreviation: 'x[1]',
				message: '',
				unknown: true,
			});
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			const paths = res.body.error.details.issues.map((issue) => issue.path).sort();
			expect(paths).toEqual(['abbreviation', 'code', 'description', 'message', 'unknown']);
			expect(res.body.error.details.issues.find((issue) => issue.path === 'description').message).toMatch(
				/curly braces or square brackets/
			);
		});

		it('accepts any payment or refund status as abbreviation (upper-cased), nothing else', async () => {
			const refund = await asUser(admin)
				.post(BASE)
				.send(body({ code: 'RF_DONE', abbreviation: ' processed ' }));
			expect(refund.status).toBe(201);
			expect(refund.body.data.abbreviation).toBe('PROCESSED');
			const payment = await asUser(admin)
				.post(BASE)
				.send(body({ code: 'PART', abbreviation: 'PARTIALLY_REFUNDED' }));
			expect(payment.status).toBe(201);

			const res = await asUser(admin)
				.post(BASE)
				.send(body({ code: 'X1', abbreviation: 'DCL' }));
			expect(res.status).toBe(400);
			expect(res.body.error.details.issues).toEqual([
				expect.objectContaining({ path: 'abbreviation', message: expect.stringMatching(/payment or refund status/) }),
			]);
			const patch = await asUser(admin).patch(`${BASE}/${payment.body.data.id}`).send({ abbreviation: 'SETTLED' });
			expect(patch.status).toBe(400);
			expect(patch.body.error.details.issues.map((issue) => issue.path)).toEqual(['abbreviation']);
		});

		it('refuses a missing field, a code over 20 characters and over-long text', async () => {
			const res = await asUser(admin)
				.post(BASE)
				.send({
					code: 'A'.repeat(21),
					description: 'd'.repeat(201),
					abbreviation: 'a'.repeat(51),
					message: 'm'.repeat(301),
				});
			expect(res.status).toBe(400);
			expect(res.body.error.details.issues.map((issue) => issue.path).sort()).toEqual([
				'abbreviation',
				'code',
				'description',
				'message',
			]);
			const missing = await asUser(admin).post(BASE).send({ code: 'X' });
			expect(missing.status).toBe(400);
			expect(missing.body.error.details.issues.map((issue) => issue.path).sort()).toEqual([
				'abbreviation',
				'description',
				'message',
			]);
		});

		it('answers 409 STATUS_CODE_ALREADY_EXISTS for a duplicate code, whatever its case', async () => {
			expect((await asUser(admin).post(BASE).send(body())).status).toBe(201);
			const dup = await asUser(admin)
				.post(BASE)
				.send(body({ code: ' declined ' }));
			expect(dup.status).toBe(409);
			expect(dup.body.error.code).toBe('STATUS_CODE_ALREADY_EXISTS');
			expect(await StatusCode.countDocuments({})).toBe(1);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.STATUS_CODE_CREATED })).toBe(1);
		});
	});

	describe('GET list, options and one', () => {
		beforeEach(async () => {
			// createdAt ascending in this order.
			const rows = [
				body({ code: 'SUCCESS', description: 'Payment successful', active: true }),
				body({ code: 'DECLINED', description: 'Declined by the bank', active: true }),
				body({ code: 'TIMEOUT', description: 'No answer from the bank', active: false }),
				body({ code: 'A.B', description: 'Literal dot code', active: true }),
				body({ code: 'AXB', description: 'Looks like a regex match', active: true }),
			];
			for (const [index, row] of rows.entries()) {
				await StatusCode.create({ ...row, createdAt: new Date(Date.UTC(2026, 0, 1 + index)) });
			}
		});

		it('pages the list, newest first by default', async () => {
			const res = await asUser(admin).get(BASE).query({ page: 1, limit: 2 });
			expect(res.status).toBe(200);
			expect(res.body.data.map((row) => row.code)).toEqual(['AXB', 'A.B']);
			expect(res.body.pagination).toEqual({ currentPage: 1, limit: 2, totalPages: 3, totalItems: 5 });
			const last = await asUser(admin).get(BASE).query({ page: 3, limit: 2 });
			expect(last.body.data.map((row) => row.code)).toEqual(['SUCCESS']);
		});

		it('sorts by code and createdAt, and refuses another sort', async () => {
			const byCode = await asUser(admin).get(BASE).query({ sort: 'code' });
			expect(byCode.body.data.map((row) => row.code)).toEqual(['A.B', 'AXB', 'DECLINED', 'SUCCESS', 'TIMEOUT']);
			const byCodeDesc = await asUser(admin).get(BASE).query({ sort: '-code' });
			expect(byCodeDesc.body.data[0].code).toBe('TIMEOUT');
			const oldest = await asUser(admin).get(BASE).query({ sort: 'createdAt' });
			expect(oldest.body.data[0].code).toBe('SUCCESS');
			const bad = await asUser(admin).get(BASE).query({ sort: 'message' });
			expect(bad.status).toBe(400);
			expect(bad.body.error.details.issues[0].path).toBe('sort');
		});

		it('filters by code and description (contains, case-insensitive, literal) and by active', async () => {
			const code = await asUser(admin).get(BASE).query({ code: 'cc' });
			expect(code.body.data.map((row) => row.code)).toEqual(['SUCCESS']);
			// "." is matched literally: only A.B, not AXB.
			const dot = await asUser(admin).get(BASE).query({ code: 'a.b' });
			expect(dot.body.data.map((row) => row.code)).toEqual(['A.B']);
			const description = await asUser(admin).get(BASE).query({ description: 'THE BANK' });
			expect(description.body.data.map((row) => row.code).sort()).toEqual(['DECLINED', 'TIMEOUT']);
			const regexInput = await asUser(admin).get(BASE).query({ description: '.*' });
			expect(regexInput.body.data).toEqual([]);
			const suspended = await asUser(admin).get(BASE).query({ active: false });
			expect(suspended.body.data.map((row) => row.code)).toEqual(['TIMEOUT']);
			const active = await asUser(admin).get(BASE).query({ active: 'true' });
			expect(active.body.pagination.totalItems).toBe(4);
			const invalid = await asUser(admin).get(BASE).query({ active: 'maybe' });
			expect(invalid.status).toBe(400);
		});

		it('options lists active codes only, by code, as { code, description }, not paginated', async () => {
			const res = await asUser(admin).get(`${BASE}/options`);
			expect(res.status).toBe(200);
			expect(res.body.pagination).toBeUndefined();
			expect(res.body.data).toEqual([
				{ code: 'A.B', description: 'Literal dot code' },
				{ code: 'AXB', description: 'Looks like a regex match' },
				{ code: 'DECLINED', description: 'Declined by the bank' },
				{ code: 'SUCCESS', description: 'Payment successful' },
			]);
		});

		it('gets one by id; unknown id is 404 NOT_FOUND, a malformed id 400', async () => {
			const stored = await StatusCode.findOne({ code: 'DECLINED' }).lean();
			const res = await asUser(admin).get(`${BASE}/${stored._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ id: stored._id, code: 'DECLINED' });
			const missing = await asUser(admin).get(`${BASE}/sc_0000000000000000000000`);
			expect(missing.status).toBe(404);
			expect(missing.body.error).toMatchObject({
				code: 'NOT_FOUND',
				details: { resource: 'StatusCode', id: 'sc_0000000000000000000000' },
			});
			const malformed = await asUser(admin).get(`${BASE}/rule_abc`);
			expect(malformed.status).toBe(400);
			expect(malformed.body.error.details.issues[0].path).toBe('statusCodeId');
		});
	});

	describe('PATCH', () => {
		let stored;

		beforeEach(async () => {
			stored = (await asUser(admin).post(BASE).send(body())).body.data;
		});

		it('updates some fields, records the changed ones in the activity log', async () => {
			const res = await asUser(admin)
				.patch(`${BASE}/${stored.id}`)
				.send({ message: ' New text ', abbreviation: 'FAILED' });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ code: 'DECLINED', message: 'New text', abbreviation: 'FAILED' });
			const activity = await ActivityLog.findOne({ action: ActivityActions.STATUS_CODE_UPDATED }).lean();
			expect(activity.changes).toEqual({
				before: { message: 'Your bank declined the payment.' },
				after: { message: 'New text' },
			});
		});

		it('renames a code that no mapping uses (stored upper-case)', async () => {
			const res = await asUser(admin).patch(`${BASE}/${stored.id}`).send({ code: 'rejected' });
			expect(res.status).toBe(200);
			expect(res.body.data.code).toBe('REJECTED');
		});

		it('answers 400 for an empty body, braces and unknown fields; 404 for an unknown id', async () => {
			const empty = await asUser(admin).patch(`${BASE}/${stored.id}`).send({});
			expect(empty.status).toBe(400);
			const braces = await asUser(admin).patch(`${BASE}/${stored.id}`).send({ message: 'a]', createdBy: 'x' });
			expect(braces.status).toBe(400);
			expect(braces.body.error.details.issues.map((issue) => issue.path).sort()).toEqual(['createdBy', 'message']);
			const missing = await asUser(admin).patch(`${BASE}/sc_0000000000000000000000`).send({ active: false });
			expect(missing.status).toBe(404);
			expect(missing.body.error.code).toBe('NOT_FOUND');
		});

		it('answers 409 STATUS_CODE_ALREADY_EXISTS when renaming onto another code', async () => {
			await asUser(admin)
				.post(BASE)
				.send(body({ code: 'SUCCESS' }));
			const res = await asUser(admin).patch(`${BASE}/${stored.id}`).send({ code: 'success' });
			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('STATUS_CODE_ALREADY_EXISTS');
			expect((await StatusCode.findById(stored.id).lean()).code).toBe('DECLINED');
		});

		it('refuses to rename a code a gateway status mapping uses (409 STATUS_CODE_IN_USE), but suspends it', async () => {
			await GatewayStatusMapping.create({
				gatewayCode: 'razorpay',
				mappings: [{ acquirerCode: 'card_declined', statusCode: 'DECLINED' }],
			});
			const rename = await asUser(admin).patch(`${BASE}/${stored.id}`).send({ code: 'REJECTED', message: 'x' });
			expect(rename.status).toBe(409);
			expect(rename.body.error).toMatchObject({
				code: 'STATUS_CODE_IN_USE',
				details: { code: 'DECLINED', gatewayCodes: ['razorpay'] },
			});
			const unchanged = await StatusCode.findById(stored.id).lean();
			expect(unchanged).toMatchObject({ code: 'DECLINED', message: 'Your bank declined the payment.' });

			// Same code (any case) is not a rename.
			const same = await asUser(admin).patch(`${BASE}/${stored.id}`).send({ code: 'declined', message: 'Same code' });
			expect(same.status).toBe(200);

			const suspend = await asUser(admin).patch(`${BASE}/${stored.id}`).send({ active: false });
			expect(suspend.status).toBe(200);
			expect(suspend.body.data.active).toBe(false);
		});

		it('a rename waits for the status-codes lock held by a mapping write (409 RESOURCE_LOCKED when it cannot get it)', async () => {
			const result = await lockManager.withLock(lockKey.statusCodes(), async () => {
				await expect(
					service.updateStatusCode(stored.id, { code: 'OTHER' }, systemContext('test', 'statusCode.test'))
				).rejects.toMatchObject({ code: 'RESOURCE_LOCKED' });
				// Not a rename: no lock needed.
				return service.updateStatusCode(stored.id, { active: false }, systemContext('test', 'statusCode.test'));
			});
			expect(result.success).toBe(true);
		}, 15000);
	});
});
