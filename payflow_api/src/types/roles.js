/** Panel roles. `admin` is platform-wide; the other three are scoped to one merchant. */
const Roles = Object.freeze({
	ADMIN: 'admin',
	OWNER: 'owner',
	DEVELOPER: 'developer',
	ANALYST: 'analyst',
});

/** Role groups used on routes: requireRole(...RoleSets.WRITE). */
const RoleSets = Object.freeze({
	ALL: Object.freeze([Roles.ADMIN, Roles.OWNER, Roles.DEVELOPER, Roles.ANALYST]), // every read endpoint
	WRITE: Object.freeze([Roles.ADMIN, Roles.OWNER, Roles.DEVELOPER]), // payments, refunds, rules, webhooks, API keys
	MANAGE: Object.freeze([Roles.ADMIN, Roles.OWNER]), // users, merchant profile, merchant settings
	ADMIN: Object.freeze([Roles.ADMIN]), // gateways + simulator, settlements, reconciliation, merchants
});

/** Roles that belong to exactly one merchant. */
const MerchantRoles = Object.freeze([Roles.OWNER, Roles.DEVELOPER, Roles.ANALYST]);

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

module.exports = { Roles, RoleSets, MerchantRoles, ActorType, UserStatus, MerchantStatus, ApiKeyStatus };
