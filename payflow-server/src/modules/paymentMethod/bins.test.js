const { parseCsv } = require('./csv.js');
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
const BinRange = require('../../database/models/binRange.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { toCountryCode } = require('../../types/countries.js');

const BASE = '/core/payment-methods/bins';

const body = (overrides = {}) => ({
	country: 'IN',
	bankCode: 'HDFC',
	cardType: 'VISADC',
	binFrom: '400000',
	binTo: '400999',
	...overrides,
});

const csv = (text) => Buffer.from(text, 'utf8');
const upload = (user, buffer, field = 'file') =>
	asUser(user).post(`${BASE}/upload`).attach(field, buffer, { filename: 'bins.csv', contentType: 'text/csv' });
const paths = (res) => res.body.error.details.issues.map((issue) => issue.path);

describe('CSV reader', () => {
	it('reads quoted fields with commas, escaped quotes and line breaks, CRLF, BOM, blank lines', () => {
		const { rows, error } = parseCsv('﻿a,b,c\r\n"x, y","say ""hi""","multi\nline"\r\n\r\n  plain  ,,last\n');
		expect(error).toBeNull();
		expect(rows).toEqual([
			{ line: 1, cells: ['a', 'b', 'c'] },
			{ line: 2, cells: ['x, y', 'say "hi"', 'multi\nline'] },
			{ line: 5, cells: ['  plain  ', '', 'last'] },
		]);
	});

	it('reports an unterminated quote and text after a closing quote', () => {
		expect(parseCsv('a,b\n"open,x\n').error).toMatch(/not closed/);
		expect(parseCsv('a,b\n"x"y,z\n').error).toMatch(/after a closing quote/);
	});

	it('maps country names and codes', () => {
		expect(toCountryCode('in')).toBe('IN');
		expect(toCountryCode(' United  Arab Emirates ')).toBe('AE');
		expect(toCountryCode('USA')).toBe('US');
		expect(toCountryCode('Atlantis')).toBeNull();
		expect(toCountryCode('XX')).toBeNull();
	});
});

describe('BIN mapping (/core/payment-methods/bins)', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;

	beforeEach(async () => {
		await clearTestDb();
		[admin, superAdmin, team] = await Promise.all([createAdmin(), createSuperAdmin(), createMerchantWithTeam()]);
	});

	it('refuses merchant users (403) and unauthenticated callers (401)', async () => {
		const stored = await BinRange.create({ ...body(), binLength: 6 });
		const merchant = asUser(team.user);
		const responses = await Promise.all([
			merchant.get(BASE),
			merchant.get(`${BASE}/${stored._id}`),
			merchant.post(BASE).send(body({ binFrom: '500000', binTo: '500001' })),
			merchant.patch(`${BASE}/${stored._id}`).send({ active: false }),
			merchant.delete(`${BASE}/${stored._id}`),
			merchant.post(`${BASE}/upload`).attach('file', csv('country,bank,type,bin_from,bin_to\n'), 'a.csv'),
		]);
		for (const res of responses) expect(res.status).toBe(403);
		expect((await api().get(BASE)).status).toBe(401);
		expect(await BinRange.countDocuments({})).toBe(1);
	});

	describe('CRUD', () => {
		it('creates, reads, updates and hard-deletes a range, with activity entries', async () => {
			const created = await asUser(admin)
				.post(BASE)
				.send(body({ country: 'in' }));
			expect(created.status).toBe(201);
			expect(created.body.data).toEqual({
				id: expect.stringMatching(/^bin_[0-9A-Za-z]{22}$/),
				country: 'IN',
				bankCode: 'HDFC',
				cardType: 'VISADC',
				binFrom: '400000',
				binTo: '400999',
				active: true,
				createdBy: admin._id,
				updatedBy: admin._id,
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
			});
			const id = created.body.data.id;
			expect((await asUser(admin).get(`${BASE}/${id}`)).body.data.binTo).toBe('400999');

			const updated = await asUser(superAdmin).patch(`${BASE}/${id}`).send({ binTo: '401999', cardType: 'VISACC' });
			expect(updated.status).toBe(200);
			expect(updated.body.data).toMatchObject({ binTo: '401999', cardType: 'VISACC', updatedBy: superAdmin._id });

			const deleted = await asUser(admin).delete(`${BASE}/${id}`);
			expect(deleted.status).toBe(200);
			expect(deleted.body.data.id).toBe(id);
			expect(await BinRange.countDocuments({})).toBe(0);
			expect((await asUser(admin).get(`${BASE}/${id}`)).status).toBe(404);
			expect((await asUser(admin).delete(`${BASE}/${id}`)).status).toBe(404);

			const actions = (await ActivityLog.find({ resourceId: id }).lean()).map((entry) => entry.action).sort();
			expect(actions).toEqual(
				[ActivityActions.BIN_RANGE_CREATED, ActivityActions.BIN_RANGE_DELETED, ActivityActions.BIN_RANGE_UPDATED].sort()
			);
		});

		it('validates fields: country, digits, length, order', async () => {
			const res = await asUser(admin)
				.post(BASE)
				.send({ country: 'XX', bankCode: '', cardType: 'A'.repeat(41), binFrom: '12345', binTo: 'abcdef' });
			expect(res.status).toBe(400);
			expect(paths(res).sort()).toEqual(['bankCode', 'binFrom', 'binTo', 'cardType', 'country']);

			const lengths = await asUser(admin)
				.post(BASE)
				.send(body({ binFrom: '400000', binTo: '4000000' }));
			expect(paths(lengths)).toEqual(['binTo']);
			const order = await asUser(admin)
				.post(BASE)
				.send(body({ binFrom: '400999', binTo: '400000' }));
			expect(paths(order)).toEqual(['binTo']);
			expect(
				(
					await asUser(admin)
						.post(BASE)
						.send(body({ binFrom: '40000000', binTo: '40000000' }))
				).status
			).toBe(201);
		});

		it('validates the merged range on PATCH', async () => {
			const id = (await asUser(admin).post(BASE).send(body())).body.data.id;
			const shorter = await asUser(admin).patch(`${BASE}/${id}`).send({ binTo: '3999999' });
			expect(shorter.status).toBe(400);
			expect(paths(shorter)).toEqual(['binTo']);
			const below = await asUser(admin).patch(`${BASE}/${id}`).send({ binFrom: '500000' });
			expect(below.status).toBe(400);
			expect((await asUser(admin).patch(`${BASE}/${id}`).send({})).status).toBe(400);
		});

		it('refuses overlapping ACTIVE ranges of the same length (409 BIN_RANGE_OVERLAP with conflictingId)', async () => {
			const first = (await asUser(admin).post(BASE).send(body())).body.data;
			const overlap = await asUser(admin)
				.post(BASE)
				.send(body({ binFrom: '400999', binTo: '401500' }));
			expect(overlap.status).toBe(409);
			expect(overlap.body.error.code).toBe('BIN_RANGE_OVERLAP');
			expect(overlap.body.error.details.conflictingId).toBe(first.id);
			const inside = await asUser(admin)
				.post(BASE)
				.send(body({ binFrom: '400100', binTo: '400200' }));
			expect(inside.status).toBe(409);

			// Touching but not overlapping, another length, or inactive: fine.
			expect(
				(
					await asUser(admin)
						.post(BASE)
						.send(body({ binFrom: '401000', binTo: '401999' }))
				).status
			).toBe(201);
			expect(
				(
					await asUser(admin)
						.post(BASE)
						.send(body({ binFrom: '40000000', binTo: '40099999' }))
				).status
			).toBe(201);
			const inactive = await asUser(admin)
				.post(BASE)
				.send(body({ binFrom: '400500', binTo: '400600', active: false }));
			expect(inactive.status).toBe(201);

			// Re-activating the overlapping inactive one is refused; changing its range to a free one is not.
			const reactivate = await asUser(admin).patch(`${BASE}/${inactive.body.data.id}`).send({ active: true });
			expect(reactivate.status).toBe(409);
			expect(reactivate.body.error.details.conflictingId).toBe(first.id);
			const moved = await asUser(admin)
				.patch(`${BASE}/${inactive.body.data.id}`)
				.send({ active: true, binFrom: '402000', binTo: '402999' });
			expect(moved.status).toBe(200);
			// A range never overlaps itself.
			expect((await asUser(admin).patch(`${BASE}/${first.id}`).send({ binTo: '400998' })).status).toBe(200);
		});

		it('lists with search (literal), country and active filters', async () => {
			await asUser(admin).post(BASE).send(body());
			await asUser(admin)
				.post(BASE)
				.send(body({ country: 'AE', bankCode: 'ENBD', cardType: 'MCCC', binFrom: '510000', binTo: '510999' }));
			await asUser(admin)
				.post(BASE)
				.send(body({ bankCode: 'SBI', binFrom: '600000', binTo: '600999', active: false }));

			const all = await asUser(admin).get(BASE);
			expect(all.body.pagination.totalItems).toBe(3);
			expect(all.body.data[0]).not.toHaveProperty('binLength');
			expect((await asUser(admin).get(`${BASE}?country=ae`)).body.data.map((r) => r.bankCode)).toEqual(['ENBD']);
			expect((await asUser(admin).get(`${BASE}?active=false`)).body.data.map((r) => r.bankCode)).toEqual(['SBI']);
			expect((await asUser(admin).get(`${BASE}?search=mccc`)).body.data.map((r) => r.bankCode)).toEqual(['ENBD']);
			expect((await asUser(admin).get(`${BASE}?search=4000`)).body.data.map((r) => r.bankCode)).toEqual(['HDFC']);
			expect((await asUser(admin).get(`${BASE}?search=${encodeURIComponent('.*')}`)).body.data).toEqual([]);
			expect((await asUser(admin).get(`${BASE}?sort=binFrom`)).body.data.map((r) => r.binFrom)).toEqual([
				'400000',
				'510000',
				'600000',
			]);
		});
	});

	describe('CSV upload', () => {
		it('stores every row of a valid file (header any case and order, quoted cells, country names)', async () => {
			const file = csv(
				'Country,BANK,Type,BIN_FROM,Bin_To\r\n' +
					'IN,HDFC,VISADC,400000,400999\r\n' +
					'"United Arab Emirates","Bank, ""Gulf""",MCCC,"51000000","51009999"\r\n' +
					'india,ICICI,RUPAYDC,600000,600999\r\n' +
					'\r\n'
			);
			const res = await upload(admin, file);
			expect(res.status).toBe(201);
			expect(res.body.data).toEqual({ created: 3, total: 3 });
			const stored = await BinRange.find({}).sort({ binFrom: 1 }).lean();
			expect(
				stored.map(({ country, bankCode, cardType, binFrom, binTo, active }) => [
					country,
					bankCode,
					cardType,
					binFrom,
					binTo,
					active,
				])
			).toEqual([
				['IN', 'HDFC', 'VISADC', '400000', '400999', true],
				['AE', 'Bank, "Gulf"', 'MCCC', '51000000', '51009999', true],
				['IN', 'ICICI', 'RUPAYDC', '600000', '600999', true],
			]);
			expect(stored.every((row) => row.createdBy === admin._id)).toBe(true);
			const activity = await ActivityLog.findOne({ action: ActivityActions.BIN_RANGES_UPLOADED }).lean();
			expect(activity.metadata).toEqual({ created: 3, total: 3 });

			const reordered = await upload(admin, csv('bin_to,bin_from,type,bank,country\n700999,700000,X,Y,IN\n'));
			expect(reordered.status).toBe(201);
			expect(await BinRange.countDocuments({ binFrom: '700000', binTo: '700999' })).toBe(1);
		});

		it('is all or nothing: any invalid row stores nothing and every problem is an issue rows.<n>.<column>', async () => {
			const file = csv(
				'country,bank,type,bin_from,bin_to\n' +
					'IN,HDFC,VISADC,400000,400999\n' +
					'Atlantis,ICICI,RUPAYDC,500000,500999\n' +
					'IN,,X,12345,abcdef\n' +
					'IN,SBI,Y,600999,600000\n' +
					'IN,SBI,Y,600000\n'
			);
			const res = await upload(admin, file);
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(paths(res)).toEqual([
				'rows.2.country',
				'rows.3.bank',
				'rows.3.bin_from',
				'rows.3.bin_to',
				'rows.4.bin_to',
				'rows.5',
			]);
			expect(await BinRange.countDocuments({})).toBe(0);
		});

		it('refuses rows that overlap each other or an active stored range (nothing stored)', async () => {
			const existing = (await asUser(admin).post(BASE).send(body())).body.data;
			const file = csv(
				'country,bank,type,bin_from,bin_to\n' +
					'IN,A,T,400500,400600\n' +
					'IN,B,T,700000,700500\n' +
					'IN,C,T,700400,700999\n' +
					'IN,D,T,800000,800999\n' +
					'IN,E,T,40050000,40060000\n'
			);
			const res = await upload(admin, file);
			expect(res.status).toBe(400);
			expect(paths(res)).toEqual(['rows.1.bin_from', 'rows.3.bin_from']);
			expect(res.body.error.details.issues[0].message).toContain(existing.id);
			expect(res.body.error.details.issues[1].message).toContain('row 2');
			expect(await BinRange.countDocuments({})).toBe(1);

			// An inactive stored range does not block.
			await asUser(admin).patch(`${BASE}/${existing.id}`).send({ active: false });
			const ok = await upload(admin, csv('country,bank,type,bin_from,bin_to\nIN,A,T,400500,400600\n'));
			expect(ok.status).toBe(201);
		});

		it('refuses a bad header, an empty file, malformed CSV, binary data and a missing file (issue path file)', async () => {
			const cases = [
				'country,bank,type,bin_from\nIN,A,T,400000\n',
				'country,bank,type,bin_from,bin_to,extra\n',
				'',
				'country,bank,type,bin_from,bin_to\n',
				'country,bank,type,bin_from,bin_to\nIN,"A,T,400000,400001\n',
			];
			for (const text of cases) {
				const res = await upload(admin, csv(text || ' '));
				expect(res.status).toBe(400);
				expect(paths(res)).toEqual(['file']);
			}
			const binary = await upload(admin, Buffer.from([0xff, 0xfe, 0x00, 0x41]));
			expect(paths(binary)).toEqual(['file']);
			const missing = await asUser(admin).post(`${BASE}/upload`).send({});
			expect(paths(missing)).toEqual(['file']);
			const wrongField = await upload(admin, csv('country,bank,type,bin_from,bin_to\n'), 'csv');
			expect(paths(wrongField)).toEqual(['file']);
			expect(await BinRange.countDocuments({})).toBe(0);
		});

		it('caps the file at 5000 rows (400) and 1 MB (413)', async () => {
			const rows = Array.from({ length: 5001 }, (_, i) => `IN,B,T,${String(100000 + i * 2)},${String(100000 + i * 2)}`);
			const tooMany = await upload(admin, csv(`country,bank,type,bin_from,bin_to\n${rows.join('\n')}\n`));
			expect(tooMany.status).toBe(400);
			expect(tooMany.body.error.details.issues[0].message).toMatch(/at most 5000/);

			const exactly = await upload(
				admin,
				csv(`country,bank,type,bin_from,bin_to\n${rows.slice(0, 5000).join('\n')}\n`)
			);
			expect(exactly.status).toBe(201);
			expect(exactly.body.data).toEqual({ created: 5000, total: 5000 });

			const huge = await upload(admin, Buffer.alloc(1024 * 1024 + 1, 0x41));
			expect(huge.status).toBe(413);
			expect(huge.body.error.code).toBe('PAYLOAD_TOO_LARGE');
		});
	});
});
