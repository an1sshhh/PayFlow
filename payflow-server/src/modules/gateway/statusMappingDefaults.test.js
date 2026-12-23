const {
	DEFAULT_STATUS_CODES,
	defaultStatusMappings,
	ensureDefaultStatusMappings,
} = require('./statusMappingDefaults.js');
const { useTestDb, clearTestDb } = require('../../../tests/helpers');
const GatewayStatusMapping = require('../../database/models/gatewayStatusMapping.js');
const StatusCode = require('../../database/models/statusCode.js');
const { MappableStatuses } = require('../../types/statusMapping.js');
const RazorpayClient = require('../payment/gateways/razorpay/index.js');

// Loading the app registers the Razorpay client whose default mapping is seeded.
require('../../app.js');

describe('default status codes and mappings (seeded at boot)', () => {
	useTestDb('status_mapping_defaults');

	beforeEach(() => clearTestDb());

	it('seeds one status code per payment / refund status and the Razorpay mapping of every acquirer code', async () => {
		const first = await ensureDefaultStatusMappings();
		expect(first).toEqual({ statusCodes: MappableStatuses.length, mappings: ['razorpay'] });

		const codes = await StatusCode.find({}).lean();
		expect(codes.map((code) => code.code).sort()).toEqual([...MappableStatuses].sort());
		for (const code of codes) {
			expect(code).toMatchObject({ abbreviation: code.code, active: true, createdBy: null });
			expect(code.message.length).toBeGreaterThan(0);
		}

		const mapping = await GatewayStatusMapping.findOne({ gatewayCode: 'razorpay' }).lean();
		expect(mapping.mappings.map((row) => row.acquirerCode)).toEqual(
			RazorpayClient.acquirerStatusCodes.map((entry) => entry.code)
		);
		expect(mapping.mappings).toHaveLength(45);
		for (const row of mapping.mappings) expect(MappableStatuses).toContain(row.statusCode);
		const byCode = Object.fromEntries(mapping.mappings.map((row) => [row.acquirerCode, row.statusCode]));
		expect(byCode).toMatchObject({
			created: 'PENDING',
			authorized: 'AUTHORIZED',
			captured: 'CAPTURED',
			refunded: 'CANCELLED',
			failed: 'FAILED',
			pending: 'PENDING',
			processed: 'PROCESSED',
			BAD_REQUEST_ERROR: 'FAILED',
			insufficient_funds: 'FAILED',
		});
		expect(mapping.mappings.find((row) => row.acquirerCode === 'captured').description).toBe(
			'Payment status: captured'
		);
	});

	it('is idempotent and never overwrites what an admin changed', async () => {
		await ensureDefaultStatusMappings();
		const before = await StatusCode.findOne({ code: 'CAPTURED' }).lean();
		await StatusCode.updateOne({ code: 'CAPTURED' }, { $set: { message: 'Paid, thank you', active: false } });
		await GatewayStatusMapping.updateOne(
			{ gatewayCode: 'razorpay' },
			{ $set: { mappings: [{ acquirerCode: 'captured', statusCode: 'AUTHORIZED' }] } }
		);
		await StatusCode.deleteOne({ code: 'PROCESSED' });

		const again = await ensureDefaultStatusMappings();
		expect(again).toEqual({ statusCodes: 1, mappings: [] });
		expect(await ensureDefaultStatusMappings()).toEqual({ statusCodes: 0, mappings: [] });

		const captured = await StatusCode.findOne({ code: 'CAPTURED' }).lean();
		expect(captured).toMatchObject({ message: 'Paid, thank you', active: false, _id: before._id });
		expect(await StatusCode.countDocuments({})).toBe(DEFAULT_STATUS_CODES.length);
		const mapping = await GatewayStatusMapping.findOne({ gatewayCode: 'razorpay' }).lean();
		expect(mapping.mappings).toEqual([expect.objectContaining({ acquirerCode: 'captured', statusCode: 'AUTHORIZED' })]);
	});

	it('keeps an existing code of the same name (e.g. created by an admin before the seed existed)', async () => {
		await StatusCode.create({ code: 'FAILED', description: 'Own', abbreviation: 'FAILED', message: 'Own message' });
		await ensureDefaultStatusMappings();
		expect(await StatusCode.find({ code: 'FAILED' }).lean()).toEqual([
			expect.objectContaining({ description: 'Own', message: 'Own message' }),
		]);
	});

	it('only seeds gateways whose client declares a default mapping', () => {
		expect(defaultStatusMappings().map((entry) => entry.gatewayCode)).toEqual(['razorpay']);
	});
});
