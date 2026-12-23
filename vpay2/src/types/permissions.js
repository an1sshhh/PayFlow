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

	// Staff pages ported from the reference admin panel. The panel ships their UI; the API does not
	// serve their endpoints yet (the panel shows "Not connected yet" on 404 ROUTE_NOT_FOUND). Labels
	// equal the panel's menu labels. Merchant users never see them.
	{ parentLabel: 'Registrations', childLabel: 'New Requests', view: [S, A], write: [S, A] },
	{ parentLabel: 'Registrations', childLabel: 'Check/Approve Request', view: [S, A], write: [S, A] },
	{ parentLabel: 'Configurations', childLabel: 'Panel Configuration', view: [S, A], write: [S] },
	{ parentLabel: 'Configurations', childLabel: 'Scheduler Configuration', view: [S, A], write: [S, A] },
	{ parentLabel: 'Configurations', childLabel: 'KYC Configuration', view: [S, A], write: [S, A] },
	{ parentLabel: 'Configurations', childLabel: 'SMTP Configuration', view: [S, A], write: [S] },
	{ parentLabel: 'Configurations', childLabel: 'Email Template Configuration', view: [S, A], write: [S, A] },
	{ parentLabel: 'Configurations', childLabel: 'Email Alert Configuration', view: [S, A], write: [S, A] },
	{ parentLabel: 'Configurations', childLabel: 'Scheduler', view: [S, A], write: [S, A] },
	{ parentLabel: 'Status Codes', childLabel: 'Status Codes List', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Payment Methods', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Business Type', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Role Management', view: [S, A], write: [S] },
	{ parentLabel: 'Masters', childLabel: 'Merchant Onboarding Workflow', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Bin List', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'BIN Configuration', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Routing Pages', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Merchant SL Templates', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'User-Agent Logs', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Acquirer Status Responses', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Admin Menu', view: [S, A], write: [S] },
	{ parentLabel: 'Masters', childLabel: 'Merchant Routes', view: [S, A], write: [S, A] },
	{ parentLabel: 'Masters', childLabel: 'Merchant Roles', view: [S, A], write: [S] },
	{ parentLabel: 'Masters', childLabel: 'Card Schema Registry', view: [S, A], write: [S, A] },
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
