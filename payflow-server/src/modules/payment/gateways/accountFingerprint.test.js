const { accountFingerprint, accountFingerprintOf } = require('./accountFingerprint.js');
const { CredentialsOnlyClient } = require('./credentialsOnly');
const RazorpayClient = require('./razorpay');

describe('accountFingerprintOf', () => {
	// Written out, not computed: payments and refunds store this value. If this test fails, every
	// stored fingerprint of a Razorpay account stops matching.
	const STORED = 'fp_2db4477e14cbee2d';
	const KEY_ID = 'rzp_test_PayFlowMock0001';

	it('Razorpay: the key id alone, whether stored as keyId or mid, equal to the stored fingerprints', () => {
		const client = new RazorpayClient();
		expect(accountFingerprint('razorpay', { keyId: KEY_ID })).toBe(STORED);
		expect(accountFingerprintOf(client, { keyId: KEY_ID })).toBe(STORED);
		expect(accountFingerprintOf(client, { mid: KEY_ID })).toBe(STORED);
		expect(accountFingerprintOf(client, { mid: KEY_ID, statusUrl: 'https://example.test' })).toBe(STORED);
		expect(accountFingerprintOf(client, { keyId: 'rzp_test_Another0000001' })).not.toBe(STORED);
	});

	it('any other client: every public value by default', () => {
		const client = new CredentialsOnlyClient('acme_pay');
		const values = { merchantCode: 'M1', terminal: 'T1' };
		expect(accountFingerprintOf(client, values)).toBe(accountFingerprint('acme_pay', values));
		expect(accountFingerprintOf(client, { ...values, terminal: 'T2' })).not.toBe(accountFingerprintOf(client, values));
	});
});
