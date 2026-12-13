const credentialDBO = require('./merchantGatewayCredentialDBO.js');
const { useTestDb } = require('../../../tests/helpers');
const { seal, open } = require('../../shared/utils/secretBox.js');
const { GatewayCredentialStatus } = require('../../types/gatewayCredentialStatus.js');
const MerchantGatewayCredential = require('../models/merchantGatewayCredential.js');

const box = (data) => ({ v: 1, iv: 'aXZpdml2aXZpdml2', tag: 'dGFndGFndGFndGFndGFndA==', data });

function credentialDoc(overrides = {}) {
	return {
		publicValues: { keyId: 'rzp_test_Abc123' },
		secret: box('Y2lwaGVydGV4dA=='),
		hints: { keySecret: 'cret', webhookSecret: 'hook' },
		verifiedAt: new Date('2026-12-01T10:00:00Z'),
		updatedBy: 'usr_staff',
		...overrides,
	};
}

describe('merchantGatewayCredentialDBO', () => {
	useTestDb();

	beforeEach(async () => {
		await MerchantGatewayCredential.deleteMany({});
	});

	it('DBO upsert twice for the same (merchant, gateway) keeps one document', async () => {
		const first = await credentialDBO.upsert('mer_A', 'razorpay', credentialDoc());
		expect(first).toMatchObject({ merchantId: 'mer_A', gatewayCode: 'razorpay', status: 'ACTIVE' });
		expect(first._id).toMatch(/^mgc_/);

		const second = await credentialDBO.upsert(
			'mer_A',
			'RazorPay',
			credentialDoc({ publicValues: { keyId: 'rzp_test_New456' }, secret: box('bmV3') })
		);
		expect(second._id).toBe(first._id);
		expect(await MerchantGatewayCredential.countDocuments({})).toBe(1);

		const stored = await credentialDBO.findOne('mer_A', 'razorpay', { withSecret: true });
		expect(stored.publicValues).toEqual({ keyId: 'rzp_test_New456' });
		expect(stored.secret).toEqual(box('bmV3'));
	});

	it('the unique index refuses a second document for the same (merchant, gateway)', async () => {
		await credentialDBO.upsert('mer_A', 'razorpay', credentialDoc());
		await expect(
			MerchantGatewayCredential.create({ merchantId: 'mer_A', gatewayCode: 'razorpay', secret: box('eA==') })
		).rejects.toMatchObject({ code: 11000 });
	});

	it('toJSON of a credential has no "secret" key', async () => {
		await credentialDBO.upsert('mer_A', 'razorpay', credentialDoc());
		const document = await MerchantGatewayCredential.findOne({ merchantId: 'mer_A' }).select('+secret');
		expect(document.secret.toObject()).toEqual(box('Y2lwaGVydGV4dA=='));
		const json = document.toJSON();
		expect(json).not.toHaveProperty('secret');
		expect(json).toMatchObject({ id: document._id, merchantId: 'mer_A', hints: { keySecret: 'cret' } });
		expect(JSON.stringify(document)).not.toContain('Y2lwaGVydGV4dA==');
	});

	it('reads leave the secret out unless asked for', async () => {
		const upserted = await credentialDBO.upsert('mer_A', 'razorpay', credentialDoc());
		expect(upserted).not.toHaveProperty('secret');
		expect(await credentialDBO.findOne('mer_A', 'razorpay')).not.toHaveProperty('secret');
		const listed = await credentialDBO.listByMerchant('mer_A');
		expect(listed).toHaveLength(1);
		expect(listed[0]).not.toHaveProperty('secret');
		expect(await credentialDBO.findOne('mer_B', 'razorpay')).toBeNull();
	});

	it('a stored box opens from a lean record and from a document, and only for its own merchant', async () => {
		await credentialDBO.upsert(
			'mer_A',
			'razorpay',
			credentialDoc({ secret: seal({ keySecret: 's1' }, 'mer_A|razorpay') })
		);
		const lean = await credentialDBO.findOne('mer_A', 'razorpay', { withSecret: true });
		expect(open(lean.secret, 'mer_A|razorpay')).toEqual({ keySecret: 's1' });
		const document = await MerchantGatewayCredential.findOne({ merchantId: 'mer_A' }).select('+secret');
		expect(open(document.secret, 'mer_A|razorpay')).toEqual({ keySecret: 's1' });

		// The record copied onto another merchant does not decrypt there.
		await credentialDBO.upsert('mer_B', 'razorpay', credentialDoc({ secret: lean.secret }));
		const copied = await credentialDBO.findOne('mer_B', 'razorpay', { withSecret: true });
		expect(() => open(copied.secret, 'mer_B|razorpay')).toThrow('credentials could not be decrypted');
	});

	it('setStatus and remove act on one (merchant, gateway) only', async () => {
		await credentialDBO.upsert('mer_A', 'razorpay', credentialDoc());
		await credentialDBO.upsert('mer_B', 'razorpay', credentialDoc());

		const disabled = await credentialDBO.setStatus('mer_A', 'razorpay', GatewayCredentialStatus.DISABLED, {
			updatedBy: 'usr_other',
		});
		expect(disabled).toMatchObject({ status: 'DISABLED', updatedBy: 'usr_other' });
		expect(disabled).not.toHaveProperty('secret');
		expect((await credentialDBO.findOne('mer_B', 'razorpay')).status).toBe('ACTIVE');
		expect(await credentialDBO.setStatus('mer_C', 'razorpay', GatewayCredentialStatus.ACTIVE)).toBeNull();
		await expect(credentialDBO.setStatus('mer_A', 'razorpay', 'PAUSED')).rejects.toThrow(/unknown status/);

		expect(await credentialDBO.remove('mer_A', 'razorpay')).toBe(true);
		expect(await credentialDBO.remove('mer_A', 'razorpay')).toBe(false);
		expect(await credentialDBO.findOne('mer_A', 'razorpay')).toBeNull();
		expect(await credentialDBO.findOne('mer_B', 'razorpay')).not.toBeNull();
	});

	it('listActiveByGateway and countActiveByGateway see ACTIVE records only, most recently verified first', async () => {
		await credentialDBO.upsert('mer_A', 'razorpay', credentialDoc({ verifiedAt: new Date('2026-12-01T00:00:00Z') }));
		await credentialDBO.upsert('mer_B', 'razorpay', credentialDoc({ verifiedAt: new Date('2026-12-05T00:00:00Z') }));
		await credentialDBO.upsert('mer_C', 'razorpay', credentialDoc());
		await credentialDBO.setStatus('mer_C', 'razorpay', GatewayCredentialStatus.DISABLED);
		await credentialDBO.upsert('mer_A', 'sim_alpha', credentialDoc());

		const active = await credentialDBO.listActiveByGateway('razorpay');
		expect(active).toEqual([
			{ merchantId: 'mer_B', updatedAt: expect.any(Date), verifiedAt: new Date('2026-12-05T00:00:00Z') },
			{ merchantId: 'mer_A', updatedAt: expect.any(Date), verifiedAt: new Date('2026-12-01T00:00:00Z') },
		]);
		expect(await credentialDBO.countActiveByGateway()).toEqual({ razorpay: 2, sim_alpha: 1 });
	});

	it('the model refuses a status outside GatewayCredentialStatus', async () => {
		await expect(
			MerchantGatewayCredential.create({
				merchantId: 'mer_A',
				gatewayCode: 'razorpay',
				...credentialDoc(),
				status: 'BOGUS',
			})
		).rejects.toThrow(/status/);
		expect(await MerchantGatewayCredential.countDocuments({})).toBe(0);
	});
});
