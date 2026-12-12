const ApiError = require('../../core/ApiError.js');
const { findMerchantById } = require('../../database/dbo/merchantDBO.js');
const { findUserByEmail, findUserById, rememberLoginNetwork, toPublicUser } = require('../../database/dbo/userDBO.js');
const User = require('../../database/models/user.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { hashPassword, verifyPassword } = require('../../shared/utils/crypto.js');
const { randomString } = require('../../shared/utils/ids.js');
const { issueTokens, verifyRefreshToken } = require('../../shared/utils/jwt.js');
const { clientNetwork } = require('../../shared/utils/network.js');
const { ok, created, fail } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { getPermissionsForRole } = require('../../types/permissions.js');
const { ActorType, MerchantStatus, Roles, UserStatus } = require('../../types/roles.js');
const merchantService = require('../merchant/service.js');

const INVALID_CREDENTIALS_MESSAGE = 'The email or password is incorrect';

let decoyHashPromise = null;

/**
 * A bcrypt hash nobody knows the password of. Login compares against it when the email is
 * unknown, so "no such user" and "wrong password" cost the same time.
 */
function decoyHash() {
	if (!decoyHashPromise) decoyHashPromise = hashPassword(randomString(32));
	return decoyHashPromise;
}

const userActor = (user) => ({ type: ActorType.USER, id: user._id, email: user.email, role: user.role });

/** The part of a merchant that travels with a session. */
const merchantSummary = (merchant) =>
	merchant ? { _id: merchant._id, name: merchant.name, slug: merchant.slug, status: merchant.status } : null;

/** `{ user, merchant, permissions }` - what the panel needs to know about the signed-in user. */
function buildProfile(user, merchant) {
	return {
		user: toPublicUser(user),
		merchant: merchantSummary(merchant),
		permissions: getPermissionsForRole(user.role),
	};
}

/** AuthSession: the profile plus a fresh token pair. */
function buildSession(user, merchant) {
	const profile = buildProfile(user, merchant);
	return {
		user: profile.user,
		merchant: profile.merchant,
		tokens: issueTokens(user),
		permissions: profile.permissions,
	};
}

/**
 * Why this user may not hold a session right now, or null. Checked AFTER the credential, so the
 * answer never tells an anonymous caller whether an account exists.
 * @returns {Promise<{ failure: object|null, merchant: object|null }>}
 */
async function checkAccount(user) {
	if (user.status !== UserStatus.ACTIVE) {
		return {
			failure: fail(HttpStatus.FORBIDDEN, 'The user account is disabled', ErrorCodes.USER_DISABLED),
			merchant: null,
		};
	}
	if (user.role === Roles.ADMIN) return { failure: null, merchant: null };

	const merchant = user.merchantId ? await findMerchantById(user.merchantId) : null;
	if (!merchant) {
		return {
			failure: fail(HttpStatus.FORBIDDEN, 'The user is not linked to a merchant', ErrorCodes.FORBIDDEN),
			merchant: null,
		};
	}
	if (merchant.status !== MerchantStatus.ACTIVE) {
		return {
			failure: fail(HttpStatus.FORBIDDEN, 'The merchant account is suspended', ErrorCodes.MERCHANT_SUSPENDED),
			merchant,
		};
	}
	return { failure: null, merchant };
}

/**
 * POST /core/auth/register - self-service sign-up: creates the merchant, its default payment
 * configuration and its first user (role `owner`) in one transaction, then signs the user in.
 *
 * @param {{ merchantName: string, email: string, password: string, name: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201, data = AuthSession. Failure: 409 EMAIL_ALREADY_EXISTS.
 */
async function register(input, ctx) {
	const result = await merchantService.provisionMerchant(
		{
			name: input.merchantName,
			contactEmail: input.email,
			owner: { email: input.email, name: input.name, password: input.password },
		},
		ctx,
		{ selfService: true }
	);
	if (!result.success) return result;

	const { merchant, owner } = result.data;
	return created(buildSession(owner, merchant), 'Account created');
}

/**
 * POST /core/auth/login
 *
 * An unknown email and a wrong password get the same answer (401 INVALID_CREDENTIALS) after the
 * same amount of work. Every outcome is written to the activity log.
 *
 * @param {{ email: string, password: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = AuthSession. Failures: 401 INVALID_CREDENTIALS,
 *          403 USER_DISABLED, 403 MERCHANT_SUSPENDED.
 */
async function login(input, ctx) {
	const user = await findUserByEmail(input.email, { withPassword: true });
	const passwordMatches = await verifyPassword(input.password, user?.passwordHash ?? (await decoyHash()));

	const recordFailure = (reason) =>
		recordActivity({
			ctx,
			actor: user ? userActor(user) : ctx?.actor,
			action: ActivityActions.AUTH_LOGIN_FAILED,
			resourceType: ActivityResourceTypes.USER,
			resourceId: user?._id ?? null,
			merchantId: user?.merchantId ?? null,
			description: 'Sign-in attempt failed',
			metadata: { email: input.email, reason },
		});

	if (!user || !passwordMatches) {
		await recordFailure(ErrorCodes.INVALID_CREDENTIALS);
		return fail(HttpStatus.UNAUTHORIZED, INVALID_CREDENTIALS_MESSAGE, ErrorCodes.INVALID_CREDENTIALS);
	}

	const { failure, merchant } = await checkAccount(user);
	if (failure) {
		await recordFailure(failure.code);
		return failure;
	}

	const signedIn = await User.findOneAndUpdate(
		{ _id: user._id },
		{ $set: { lastLoginAt: new Date() } },
		{ returnDocument: 'after' }
	)
		.lean()
		.exec();
	// The account was deleted between the two statements.
	if (!signedIn) return fail(HttpStatus.UNAUTHORIZED, INVALID_CREDENTIALS_MESSAGE, ErrorCodes.INVALID_CREDENTIALS);
	// The per-account login limiter keeps this network out of the reach of other people's failures.
	await rememberLoginNetwork(signedIn._id, clientNetwork(ctx?.ip));

	await recordActivity({
		ctx,
		actor: userActor(signedIn),
		action: ActivityActions.AUTH_LOGIN,
		resourceType: ActivityResourceTypes.USER,
		resourceId: signedIn._id,
		merchantId: signedIn.merchantId ?? null,
		description: `${signedIn.name} signed in`,
	});
	return ok(buildSession(signedIn, merchant), 'Signed in');
}

/**
 * POST /core/auth/refresh - a new token pair for a valid refresh token. The refresh token is
 * re-issued; older ones stay valid until they expire or the user's tokenVersion changes.
 *
 * @param {{ refreshToken: string }} input
 * @returns {Promise<object>} ServiceResult, data = AuthSession. Failures: 401 INVALID_TOKEN,
 *          401 TOKEN_EXPIRED, 403 USER_DISABLED, 403 MERCHANT_SUSPENDED.
 */
async function refresh(input) {
	let claims;
	try {
		claims = verifyRefreshToken(input.refreshToken);
	} catch (error) {
		if (!ApiError.isApiError(error)) throw error;
		return fail(error.statusCode, error.message, error.code);
	}

	const user = await findUserById(claims.sub);
	if (!user || (user.tokenVersion ?? 0) !== claims.tv) {
		return fail(HttpStatus.UNAUTHORIZED, 'The session is no longer valid. Sign in again.', ErrorCodes.INVALID_TOKEN);
	}

	const { failure, merchant } = await checkAccount(user);
	if (failure) return failure;
	return ok(buildSession(user, merchant), 'Session refreshed');
}

/**
 * POST /core/auth/logout - ends every session of the user: all their access and refresh tokens
 * stop working at once.
 *
 * @param {string} userId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data null
 */
async function logout(userId, ctx) {
	const user = await User.findOneAndUpdate({ _id: userId }, { $inc: { tokenVersion: 1 } }, { returnDocument: 'after' })
		.lean()
		.exec();
	if (user) {
		await recordActivity({
			ctx,
			actor: userActor(user),
			action: ActivityActions.AUTH_LOGOUT,
			resourceType: ActivityResourceTypes.USER,
			resourceId: user._id,
			merchantId: user.merchantId ?? null,
			description: `${user.name} signed out`,
		});
	}
	return ok(null, 'Signed out');
}

/**
 * GET /core/auth/me
 * @param {string} userId
 * @returns {Promise<object>} ServiceResult, data `{ user, merchant, permissions }`
 */
async function me(userId) {
	const user = await findUserById(userId);
	if (!user) {
		return fail(HttpStatus.UNAUTHORIZED, 'The session is no longer valid. Sign in again.', ErrorCodes.INVALID_TOKEN);
	}
	const merchant = user.merchantId ? await findMerchantById(user.merchantId) : null;
	return ok(buildProfile(user, merchant));
}

/**
 * POST /core/auth/change-password - the signed-in user changes their own password. Every other
 * session of the user ends; the caller continues with the returned tokens.
 *
 * @param {string} userId
 * @param {{ currentPassword: string, newPassword: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data `{ tokens }`. Failure: 401 INVALID_CREDENTIALS.
 */
async function changePassword(userId, input, ctx) {
	const user = await findUserById(userId, { withPassword: true });
	const passwordMatches = await verifyPassword(input.currentPassword, user?.passwordHash ?? (await decoyHash()));
	if (!user || !passwordMatches) {
		return fail(HttpStatus.UNAUTHORIZED, 'The current password is incorrect', ErrorCodes.INVALID_CREDENTIALS);
	}

	const passwordHash = await hashPassword(input.newPassword);
	// Guarded by the password that was just verified: of two concurrent changes only one applies.
	const updated = await User.findOneAndUpdate(
		{ _id: userId, passwordHash: user.passwordHash },
		{ $set: { passwordHash }, $inc: { tokenVersion: 1 } },
		{ returnDocument: 'after' }
	)
		.lean()
		.exec();
	if (!updated) {
		return fail(HttpStatus.UNAUTHORIZED, 'The current password is incorrect', ErrorCodes.INVALID_CREDENTIALS);
	}

	await recordActivity({
		ctx,
		actor: userActor(updated),
		action: ActivityActions.AUTH_PASSWORD_CHANGED,
		resourceType: ActivityResourceTypes.USER,
		resourceId: updated._id,
		merchantId: updated.merchantId ?? null,
		description: `${updated.name} changed their password`,
	});
	return ok({ tokens: issueTokens(updated) }, 'Password changed');
}

Object.assign(module.exports, { register, login, refresh, logout, me, changePassword });
