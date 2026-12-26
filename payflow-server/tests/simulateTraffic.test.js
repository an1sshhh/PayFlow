const { execFile } = require('child_process');
const path = require('path');
const { promisify } = require('util');

const { registerRazorpayMock } = require('./fixtures/razorpayMock');
const { useTestDb, createMerchantWithTeam, createRazorpayGateway, restoreGateways } = require('./helpers');
const app = require('../src/app.js');
const Payment = require('../src/database/models/payment.js');

const SCRIPT = path.resolve(__dirname, '../scripts/simulateTraffic.js');

describe('scripts/simulateTraffic.js', () => {
	useTestDb();

	it('authenticates with the merchant id and secret and creates payments', async () => {
		await createRazorpayGateway();
		registerRazorpayMock();
		const team = await createMerchantWithTeam();
		const server = app.listen(0);
		try {
			const args = ['--url', `http://127.0.0.1:${server.address().port}`, '--merchant', team.merchant._id];
			args.push('--key', team.apiKeySecret, '--count', '3', '--rate', '0', '--retry-rate', '1');
			const { stdout } = await promisify(execFile)(process.execPath, [SCRIPT, ...args]);
			expect(stdout).toMatch(/3 {2}payment PENDING/);
			expect(stdout).toMatch(/3 {2}idempotent replay/);
			expect(stdout).toContain('/checkout/pay_');
			expect(stdout).not.toContain('HTTP 4');
			expect(await Payment.countDocuments({ merchantId: team.merchant._id })).toBe(3);
		} finally {
			await new Promise((resolve) => server.close(resolve));
			restoreGateways();
		}
	});
});
