const { Roles } = require('./roles.js');

/**
 * Panel navigation permissions. The panel's route guard reads `data.permission =
 * { parentLabel, childLabel }` and looks the pair up in the `permissions` array returned by
 * POST /core/auth/login and GET /core/auth/me.
 *
 *   view  = the role may open the page (GET endpoints)
 *   write = the role may use the page's mutating actions
 *
 * The API enforces access on its own with requireRole(); this table only drives the UI and must
 * stay in line with the role lists of docs/CONTRACT.md section 13.
 */
const A = Roles.ADMIN;
const O = Roles.OWNER;
const D = Roles.DEVELOPER;
const N = Roles.ANALYST;

const PermissionMatrix = Object.freeze([
	{ parentLabel: 'Dashboard', childLabel: 'Overview', view: [A, O, D, N], write: [] },

	{ parentLabel: 'Payments', childLabel: 'Transactions', view: [A, O, D, N], write: [A, O, D] },
	{ parentLabel: 'Payments', childLabel: 'Refunds', view: [A, O, D, N], write: [A, O, D] },
	{ parentLabel: 'Payments', childLabel: 'Test Payment', view: [A, O, D], write: [A, O, D] },

	{ parentLabel: 'Routing', childLabel: 'Rules', view: [A, O, D, N], write: [A, O, D] },
	{ parentLabel: 'Routing', childLabel: 'Simulator', view: [A, O, D, N], write: [A, O, D, N] },

	{ parentLabel: 'Gateways', childLabel: 'Gateways', view: [A, O, D, N], write: [A] },
	{ parentLabel: 'Gateways', childLabel: 'Performance', view: [A, O, D, N], write: [] },

	{ parentLabel: 'Webhooks', childLabel: 'Endpoints', view: [A, O, D, N], write: [A, O, D] },
	{ parentLabel: 'Webhooks', childLabel: 'Deliveries', view: [A, O, D, N], write: [A, O, D] },

	{ parentLabel: 'Ledger', childLabel: 'Balances', view: [A, O, D, N], write: [] },
	{ parentLabel: 'Ledger', childLabel: 'Transactions', view: [A, O, D, N], write: [] },

	{ parentLabel: 'Reconciliation', childLabel: 'Settlements', view: [A], write: [A] },
	{ parentLabel: 'Reconciliation', childLabel: 'Reports', view: [A], write: [A] },

	{ parentLabel: 'Settings', childLabel: 'Merchant Profile', view: [A, O, D, N], write: [A, O] },
	{ parentLabel: 'Settings', childLabel: 'Payment Configuration', view: [A, O, D, N], write: [A, O] },
	{ parentLabel: 'Settings', childLabel: 'Users', view: [A, O], write: [A, O] },
	{ parentLabel: 'Settings', childLabel: 'API Keys', view: [A, O, D], write: [A, O, D] },

	{ parentLabel: 'Admin', childLabel: 'Merchants', view: [A], write: [A] },
	{ parentLabel: 'Admin', childLabel: 'Activity Log', view: [A, O], write: [] },
]);

/**
 * @param {string} role one of Roles
 * @returns {{ parentLabel: string, childLabel: string, canView: boolean, canWrite: boolean }[]}
 *          every entry the role may at least view
 */
function getPermissionsForRole(role) {
	return PermissionMatrix.filter((entry) => entry.view.includes(role)).map((entry) => ({
		parentLabel: entry.parentLabel,
		childLabel: entry.childLabel,
		canView: true,
		canWrite: entry.write.includes(role),
	}));
}

module.exports = { PermissionMatrix, getPermissionsForRole };
