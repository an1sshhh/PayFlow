const config = require('../../config.js');
const { isDuplicateKeyError } = require('../../database/index.js');
const User = require('../../database/models/user.js');
const { accountEmail, password } = require('../../schema/auth.js');
const { hashPassword, verifyPassword } = require('../../shared/utils/crypto.js');
const { Roles, UserStatus } = require('../../types/roles.js');

function validateSuperAdmin() {
	const email = accountEmail.required().validate(config.superAdmin.email);
	if (email.error) throw new Error('SUPER_EMAIL must be a valid email address');
	if (password.required().validate(config.superAdmin.password).error) {
		throw new Error('SUPER_PASS is required and must meet the panel password policy');
	}
	return { email: email.value, password: config.superAdmin.password };
}

// Run after the unique indexes are ready and before accepting requests.
async function syncSuperAdmin({ email, password: secret }) {
	const role = Roles.SUPER_ADMIN;
	const status = UserStatus.ACTIVE;
	const find = () => User.findOne({ role }).select('+passwordHash').lean().exec();
	const conflict = () => new Error('SUPER_EMAIL belongs to another user. Choose a separate address.');
	if (await User.exists({ email, role: { $ne: role } })) throw conflict();

	let current = await find();
	if (!current) {
		try {
			await User.create({ email, role, status, name: 'Super Admin', passwordHash: await hashPassword(secret) });
			return;
		} catch (error) {
			if (!isDuplicateKeyError(error)) throw error;
			// Another server may have provisioned the account concurrently.
			current = await find();
			if (!current || current.email !== email) throw conflict();
		}
	}

	const matches = await verifyPassword(secret, current.passwordHash);
	if (matches && current.email === email && current.status === status && current.merchantId == null) return;
	const passwordHash = matches ? current.passwordHash : await hashPassword(secret);
	await User.updateOne(
		{ _id: current._id, role },
		{
			$set: { email, passwordHash, status, merchantId: null, lastLoginAt: null },
			$unset: { knownLoginNetworks: 1 },
			$inc: { tokenVersion: 1 },
		}
	);
}

module.exports = { validateSuperAdmin, syncSuperAdmin };
