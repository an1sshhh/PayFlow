/**
 * Request contexts for the seed: the same shape buildContext(req) produces for a real request, so
 * the services record the right actor, source and merchant scope.
 */
const { randomString } = require('../../src/shared/utils/ids.js');
const { PaymentSource } = require('../../src/types/paymentMethods.js');
const { ActorType, Roles, isStaffRole } = require('../../src/types/roles.js');

const base = () => ({
	requestId: `seed_${randomString(16)}`,
	idempotencyKey: null,
	ip: '127.0.0.1',
	userAgent: 'payflow-seed/1.0',
});

const seedContext = {
	/** The merchant's backend calling /api/v1 with an API key. */
	apiKey(apiKey) {
		return {
			...base(),
			actor: { type: ActorType.API_KEY, id: apiKey._id },
			merchantId: apiKey.merchantId,
			role: null,
			isStaff: false,
			isSuperAdmin: false,
			source: PaymentSource.API,
		};
	},

	/** A panel user; `merchantId` is the scope (null = an admin looking at every merchant). */
	user(user, merchantId = user.merchantId ?? null) {
		return {
			...base(),
			actor: { type: ActorType.USER, id: user._id, email: user.email, role: user.role },
			merchantId,
			role: user.role,
			isStaff: isStaffRole(user.role),
			isSuperAdmin: user.role === Roles.SUPER_ADMIN,
			source: PaymentSource.PANEL,
		};
	},
};

module.exports = { seedContext };
