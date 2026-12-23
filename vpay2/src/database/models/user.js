const { UserStatus } = require('../../types/roles.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** A panel user. `admin` users have no merchant; every other role belongs to exactly one. */
const userSchema = new Schema(
	{
		_id: idField('user'),
		email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
		passwordHash: { type: String, required: true, select: false }, // bcrypt
		name: { type: String, required: true, trim: true, maxlength: 120 },
		role: { type: String, required: true }, // Roles
		merchantId: { type: String, default: null }, // null only for admin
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
// "Users of this merchant" list and the last-owner check.
userSchema.index({ merchantId: 1, role: 1, status: 1 });

module.exports = defineModel('User', userSchema, 'users');
