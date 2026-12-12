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
const S = Roles.SUPER_ADMIN;
const A = Roles.ADMIN;
const M = Roles.MERCHANT;

const PermissionMatrix = Object.freeze([
	{ parentLabel: 'Dashboard', childLabel: 'Overview', view: [S, A, M], write: [] },

	{ parentLabel: 'Payments', childLabel: 'Transactions', view: [S, A, M], write: [S, A, M] },
	{ parentLabel: 'Payments', childLabel: 'Refunds', view: [S, A, M], write: [S, A, M] },
	{ parentLabel: 'Payments', childLabel: 'Test Payment', view: [S, A, M], write: [S, A, M] },

	{ parentLabel: 'Routing', childLabel: 'Rules', view: [S, A], write: [S, A] },
	{ parentLabel: 'Routing', childLabel: 'Simulator', view: [S, A], write: [S, A] },

	{ parentLabel: 'Gateways', childLabel: 'Gateways', view: [S, A], write: [S] },
	{ parentLabel: 'Gateways', childLabel: 'Performance', view: [S, A], write: [] },

	{ parentLabel: 'Webhooks', childLabel: 'Endpoints', view: [S, A, M], write: [S, A, M] },
	{ parentLabel: 'Webhooks', childLabel: 'Deliveries', view: [S, A, M], write: [S, A, M] },

	{ parentLabel: 'Ledger', childLabel: 'Balances', view: [S, A, M], write: [] },
	{ parentLabel: 'Ledger', childLabel: 'Transactions', view: [S, A, M], write: [] },

	{ parentLabel: 'Reconciliation', childLabel: 'Settlements', view: [S, A], write: [S] },
	{ parentLabel: 'Reconciliation', childLabel: 'Reports', view: [S, A], write: [S] },

	{ parentLabel: 'Settings', childLabel: 'Merchant Profile', view: [S, A, M], write: [S, A] },
	{ parentLabel: 'Settings', childLabel: 'Payment Configuration', view: [S, A, M], write: [S, A] },
	{ parentLabel: 'Settings', childLabel: 'Users', view: [S, A], write: [S, A] }, // staff users: super_admin only (service rule)

	{ parentLabel: 'Admin', childLabel: 'Merchants', view: [S, A], write: [S, A] },
	{ parentLabel: 'Admin', childLabel: 'Activity Log', view: [S, A], write: [] },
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
