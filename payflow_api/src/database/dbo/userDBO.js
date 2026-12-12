const { Roles, UserStatus } = require('../../types/roles.js');
const User = require('../models/user.js');

/**
 * @param {string} userId
 * @param {{ session?: import('mongoose').ClientSession, withPassword?: boolean }} [options]
 *        withPassword: also load `passwordHash` (it is `select: false`)
 * @returns {Promise<object|null>} lean user
 */
async function findUserById(userId, options = {}) {
	const query = User.findById(userId).session(options.session ?? null);
	if (options.withPassword) query.select('+passwordHash');
	return query.lean().exec();
}

/**
 * @param {string} email already normalized (trimmed, lowercased)
 * @param {{ session?: import('mongoose').ClientSession, withPassword?: boolean }} [options]
 * @returns {Promise<object|null>} lean user
 */
async function findUserByEmail(email, options = {}) {
	const query = User.findOne({ email }).session(options.session ?? null);
	if (options.withPassword) query.select('+passwordHash');
	return query.lean().exec();
}

/** @returns {Promise<boolean>} true when a user with this email exists (emails are unique platform-wide) */
async function emailExists(email, options = {}) {
	const found = await User.exists({ email }).session(options.session ?? null);
	return Boolean(found);
}

/**
 * Number of ACTIVE owners of a merchant - a merchant must always keep at least one.
 * @param {string} merchantId
 * @param {{ session?: import('mongoose').ClientSession, excludeUserId?: string }} [options]
 * @returns {Promise<number>}
 */
async function countActiveOwners(merchantId, options = {}) {
	const filter = { merchantId, role: Roles.OWNER, status: UserStatus.ACTIVE };
	if (options.excludeUserId) filter._id = { $ne: options.excludeUserId };
	return User.countDocuments(filter)
		.session(options.session ?? null)
		.exec();
}

const KNOWN_LOGIN_NETWORKS_MAX = 5;

/**
 * Remembers the client network of a successful sign-in (User.knownLoginNetworks: newest last, at
 * most KNOWN_LOGIN_NETWORKS_MAX, no duplicates).
 * @param {string} userId
 * @param {string|null} network clientNetwork(ip); nothing is stored without one
 * @returns {Promise<void>}
 */
async function rememberLoginNetwork(userId, network) {
	if (!network) return;
	const earlier = { $filter: { input: { $ifNull: ['$knownLoginNetworks', []] }, cond: { $ne: ['$$this', network] } } };
	await User.collection.updateOne({ _id: userId }, [
		{ $set: { knownLoginNetworks: { $slice: [{ $concatArrays: [earlier, [network]] }, -KNOWN_LOGIN_NETWORKS_MAX] } } },
	]);
}

/**
 * @param {string} email already normalized
 * @param {string|null} network
 * @returns {Promise<boolean>} true when the user with this email signed in from this network recently
 */
async function isKnownLoginNetwork(email, network) {
	if (!email || !network) return false;
	return Boolean(await User.exists({ email, knownLoginNetworks: network }));
}

/**
 * The user as it may leave the service layer: a plain object without `passwordHash` and
 * `knownLoginNetworks`. Accepts a hydrated document or a lean object.
 * @param {object|null} user
 * @returns {object|null}
 */
function toPublicUser(user) {
	if (!user) return null;
	const plain = typeof user.toObject === 'function' ? user.toObject() : { ...user };
	delete plain.passwordHash;
	delete plain.knownLoginNetworks;
	return plain;
}

module.exports = {
	findUserById,
	findUserByEmail,
	emailExists,
	countActiveOwners,
	rememberLoginNetwork,
	isKnownLoginNetwork,
	toPublicUser,
};
