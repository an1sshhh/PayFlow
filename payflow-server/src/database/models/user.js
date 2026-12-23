const { MerchantAccessKeys } = require('../../types/permissions.js');
const { Roles, UserStatus } = require('../../types/roles.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** Staff have no merchant. Every other role belongs to exactly one. */
const userSchema = new Schema(
	{
		_id: idField('user'),
		email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
		passwordHash: { type: String, required: true, select: false }, // bcrypt
		name: { type: String, required: true, trim: true, maxlength: 120 },
		role: { type: String, required: true }, // Roles
		merchantAccess: {
			type: new Schema(
				{
					role: { type: String, enum: ['ADMIN', 'USER'], required: true },
					permissions: [{ type: String, enum: MerchantAccessKeys }],
				},
				{ _id: false }
			),
			default: undefined,
		},
		merchantId: { type: String, default: null }, // null for staff
		status: { type: String, default: UserStatus.ACTIVE }, // UserStatus
		// Embedded in every JWT (`tv`). Incrementing it revokes all outstanding tokens of the user.
		tokenVersion: { type: Number, default: 0 },
		lastLoginAt: { type: Date, default: null },
		// Client networks (IPv4 address / IPv6 /56) of the last successful sign-ins, newest last, at
		// most 5. The per-account login limiter counts failures from these networks in their own
		// bucket, so nobody can lock a user out of the networks they sign in from. Never exposed.
		knownLoginNetworks: { type: [String], default: undefined, select: false },
		createdBy: { type: String, default: null }, // user id
	},
	baseOptions('users', { hidden: ['passwordHash', 'knownLoginNetworks'] })
);

// Login lookup; an email identifies one user platform-wide.
userSchema.index({ email: 1 }, { unique: true });
// A disabled account still occupies the single Super Admin slot.
userSchema.index({ role: 1 }, { unique: true, partialFilterExpression: { role: Roles.SUPER_ADMIN } });
userSchema.index({ merchantId: 1, role: 1, status: 1 });

module.exports = defineModel('User', userSchema, 'users');
