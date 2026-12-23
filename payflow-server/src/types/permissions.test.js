const { getPermissionsForRole, PermissionMatrix } = require('./permissions.js');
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
				expect.arrayContaining(['Admin/Merchants', 'Admin/Activity Log', 'Settings/Users'])
			);
		}
		for (const role of Object.values(Roles)) expect(viewOf(role)).not.toContain('Settings/API Keys');
		expect(viewOf(Roles.MERCHANT)).not.toContain('Settings/Users');
	});

	it('shows the ported reference pages to staff only, with super-admin-only writes on access and platform settings', () => {
		const ported = PermissionMatrix.filter(
			(entry) => !entry.view.includes(Roles.MERCHANT) && entry.parentLabel === 'Masters'
		);
		expect(ported.length).toBeGreaterThan(0);
		for (const role of [Roles.SUPER_ADMIN, Roles.ADMIN]) {
			expect(viewOf(role)).toEqual(
				expect.arrayContaining([
					'Status Codes/Status Codes List',
					'Configurations/Email Alert Configuration',
				])
			);
		}
		expect(viewOf(Roles.MERCHANT)).not.toContain('Status Codes/Status Codes List');
		expect(writeOf(Roles.ADMIN)).toContain('Status Codes/Status Codes List');
	});

	it('leaves out the reference pages that were dropped', () => {
		const labels = PermissionMatrix.map(label);
		for (const parent of ['Automation', 'Merchant Acquirer Copy', 'Reseller Management', 'Whitelabel', 'Tickets']) {
			expect(PermissionMatrix.filter((entry) => entry.parentLabel === parent)).toEqual([]);
		}
		for (const dropped of [
			'Configurations/MIS Configuration',
			'Configurations/MCP Configuration',
			'Configurations/Panel Configuration',
			'Configurations/Scheduler Configuration',
			'Routing/Rules',
			'Routing/Simulator',
			'Masters/Offers',
			'Masters/Exchange Rates',
			'Masters/Role Management',
			'Masters/Admin Menu',
			'Masters/Business Type',
			'Masters/Merchant Routes',
			'Masters/Merchant Roles',
		]) {
			expect(labels).not.toContain(dropped);
		}
		expect(labels).toContain('Configurations/Email Alert Configuration');
	});

	it('has no duplicate parent / child pairs', () => {
		const pairs = PermissionMatrix.map(label);
		expect(new Set(pairs).size).toBe(pairs.length);
	});

	it('returns nothing for an unknown role', () => {
		expect(getPermissionsForRole('owner')).toEqual([]);
	});
});
