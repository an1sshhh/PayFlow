/** Panel roles. `super_admin` and `admin` are staff (platform-wide); `merchant` belongs to one merchant. */
const Roles = Object.freeze({
	SUPER_ADMIN: 'super_admin',
	ADMIN: 'admin',
	MERCHANT: 'merchant',
});

/** Roles that see every merchant (unscoped). */
const StaffRoles = Object.freeze([Roles.SUPER_ADMIN, Roles.ADMIN]);

/** Role groups used on routes: requireRole(RoleSets.STAFF). */
const RoleSets = Object.freeze({
	ALL: Object.freeze([Roles.SUPER_ADMIN, Roles.ADMIN, Roles.MERCHANT]),
	STAFF: StaffRoles,
	SUPER: Object.freeze([Roles.SUPER_ADMIN]),
});

/** @returns {boolean} true for super_admin and admin */
function isStaffRole(role) {
	return StaffRoles.includes(role);
}

/** Who performed an action (createdBy.type, ActivityLog.actor.type, PaymentEvent.actor.type). */
const ActorType = Object.freeze({
	USER: 'user',
	API_KEY: 'api_key',
	SYSTEM: 'system',
	GATEWAY: 'gateway',
});

const UserStatus = Object.freeze({
	ACTIVE: 'ACTIVE',
	DISABLED: 'DISABLED',
});

const MerchantStatus = Object.freeze({
	ACTIVE: 'ACTIVE',
	SUSPENDED: 'SUSPENDED',
});

const ApiKeyStatus = Object.freeze({
	ACTIVE: 'ACTIVE',
	REVOKED: 'REVOKED',
});

module.exports = { Roles, StaffRoles, RoleSets, isStaffRole, ActorType, UserStatus, MerchantStatus, ApiKeyStatus };
