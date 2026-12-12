const { getPermissionsForRole } = require('./permissions.js');
const { Roles } = require('./roles.js');

const label = (entry) => `${entry.parentLabel}/${entry.childLabel}`;
const viewOf = (role) => getPermissionsForRole(role).map(label).sort();
const writeOf = (role) =>
	getPermissionsForRole(role)
		.filter((entry) => entry.canWrite)
		.map(label)
		.sort();

describe('getPermissionsForRole', () => {
	it('gives a merchant user exactly the merchant-facing pages', () => {
		expect(viewOf(Roles.MERCHANT)).toEqual(
			[
				'Dashboard/Overview',
				'Payments/Transactions',
				'Payments/Refunds',
				'Payments/Test Payment',
				'Webhooks/Endpoints',
				'Webhooks/Deliveries',
				'Ledger/Balances',
				'Ledger/Transactions',
				'Settings/Merchant Profile',
				'Settings/Payment Configuration',
			].sort()
		);
	});

	it('lets a merchant user write only on payments, refunds, test payment and webhooks', () => {
		expect(writeOf(Roles.MERCHANT)).toEqual(
			[
				'Payments/Transactions',
				'Payments/Refunds',
				'Payments/Test Payment',
				'Webhooks/Endpoints',
				'Webhooks/Deliveries',
			].sort()
		);
	});

	it('keeps an admin out of gateway and reconciliation writes', () => {
		const admin = getPermissionsForRole(Roles.ADMIN);
		const gateways = admin.find((entry) => label(entry) === 'Gateways/Gateways');
		expect(gateways.canView).toBe(true);
		expect(gateways.canWrite).toBe(false);
		const reconciliation = admin.filter((entry) => entry.parentLabel === 'Reconciliation');
		expect(reconciliation.length).toBeGreaterThan(0);
		expect(reconciliation.every((entry) => entry.canView && !entry.canWrite)).toBe(true);
	});

	it('lets a super admin write gateways and reconciliation', () => {
		const writes = writeOf(Roles.SUPER_ADMIN);
		expect(writes).toEqual(
			expect.arrayContaining(['Gateways/Gateways', 'Reconciliation/Settlements', 'Reconciliation/Reports'])
		);
	});

	it('gives staff the staff pages and no API Keys page for anyone', () => {
		for (const role of [Roles.SUPER_ADMIN, Roles.ADMIN]) {
			expect(viewOf(role)).toEqual(
				expect.arrayContaining(['Admin/Merchants', 'Admin/Activity Log', 'Settings/Users', 'Routing/Rules'])
			);
		}
		for (const role of Object.values(Roles)) expect(viewOf(role)).not.toContain('Settings/API Keys');
		expect(viewOf(Roles.MERCHANT)).not.toContain('Settings/Users');
	});

	it('returns nothing for an unknown role', () => {
		expect(getPermissionsForRole('owner')).toEqual([]);
	});
});
