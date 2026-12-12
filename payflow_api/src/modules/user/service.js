const { countActiveOwners, emailExists, findUserById, toPublicUser } = require('../../database/dbo/userDBO.js');
const { isDuplicateKeyError } = require('../../database/index.js');
const Merchant = require('../../database/models/merchant.js');
const User = require('../../database/models/user.js');
const { lockManager } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { hashPassword } = require('../../shared/utils/crypto.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { ok, created, fail, page: pageResult } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { Roles, UserStatus } = require('../../types/roles.js');

const SORT_FIELDS = ['createdAt', 'name', 'email'];
const TEAM_LOCK_WAIT_MS = 5000;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Serializes every change that can take an owner away from a merchant (role change, disabling,
 * deleting). Without it two requests could each demote "the other" owner and leave none.
 */
const teamLockKey = (merchantId) => `merchant-users:${merchantId}`;

function userNotFound(userId) {
	return fail(HttpStatus.NOT_FOUND, 'User not found', ErrorCodes.NOT_FOUND, { resource: 'User', id: userId });
}

function emailTaken() {
	return fail(HttpStatus.CONFLICT, 'A user with this email already exists', ErrorCodes.EMAIL_ALREADY_EXISTS);
}

function forbidden(message) {
	return fail(HttpStatus.FORBIDDEN, message, ErrorCodes.FORBIDDEN);
}

/**
 * May the caller see / touch this user at all? A caller scoped to a merchant only reaches that
 * merchant's users (platform admins have no merchant, so they are out of reach as well); only a
 * platform admin reaches other admins.
 */
function withinReach(user, ctx) {
	if (!user) return false;
	if (ctx.merchantId && user.merchantId !== ctx.merchantId) return false;
	if (!ctx.isAdmin && (user.role === Roles.ADMIN || !ctx.merchantId)) return false;
	return true;
}

/** Runs `fn` under the team lock of the user's merchant (admins have no team: no lock). */
function withTeamLock(merchantId, fn) {
	if (!merchantId) return fn();
	return lockManager.withLock(teamLockKey(merchantId), fn, { waitMs: TEAM_LOCK_WAIT_MS });
}

/**
 * GET /core/users - owners see the users of their merchant; an admin sees the users of the
 * selected merchant, or everybody (admins included) when no merchant is selected.
 *
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, role?: string[],
 *           status?: string[], q?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult page of User
 */
async function listUsers(query, ctx) {
	if (!ctx.isAdmin && !ctx.merchantId) return forbidden('You do not have access to this merchant');

	const { page, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, SORT_FIELDS);
	if (!sort) {
		return fail(HttpStatus.BAD_REQUEST, `sort must be one of: ${SORT_FIELDS.join(', ')}`, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'sort', message: `sort must be one of: ${SORT_FIELDS.join(', ')}` }],
		});
	}

	const filter = { ...dateRangeFilter(query.from, query.to) };
	if (ctx.merchantId) filter.merchantId = ctx.merchantId;
	if (query.role?.length) filter.role = { $in: query.role };
	if (query.status?.length) filter.status = { $in: query.status };
	if (query.q) {
		const pattern = new RegExp(escapeRegExp(query.q), 'i');
		filter.$or = [{ name: pattern }, { email: pattern }];
	}

	const { items, pagination } = await paginate(User, filter, { page, limit, sort });
	return pageResult(items, pagination);
}

/**
 * POST /core/users - invite a user (the creator sets the first password).
 *
 *  - an owner creates users of their own merchant with the roles owner / developer / analyst
 *  - an admin creates anybody; a merchant role needs a merchant (`merchantId` in the body, else
 *    the selected merchant): 400 MERCHANT_REQUIRED without one
 *  - only an admin creates admins, and an admin belongs to no merchant
 *
 * @param {{ email: string, name: string, role: string, password: string, merchantId?: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201, data = User. Failures: 409 EMAIL_ALREADY_EXISTS,
 *          400 MERCHANT_REQUIRED, 403 FORBIDDEN, 404 MERCHANT_NOT_FOUND.
 */
async function createUser(input, ctx) {
	let merchantId = null;
	if (input.role === Roles.ADMIN) {
		if (!ctx.isAdmin) return forbidden('Only a platform admin can create admin users');
	} else {
		if (!ctx.isAdmin && (!ctx.merchantId || (input.merchantId && input.merchantId !== ctx.merchantId))) {
			return forbidden('You do not have access to this merchant');
		}
		merchantId = input.merchantId ?? ctx.merchantId;
		if (!merchantId) {
			return fail(
				HttpStatus.BAD_REQUEST,
				'A merchant is required for this role (merchantId in the body or the X-Merchant-Id header)',
				ErrorCodes.MERCHANT_REQUIRED
			);
		}
		if (!(await Merchant.exists({ _id: merchantId }))) {
			return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
				resource: 'Merchant',
				id: merchantId,
			});
		}
	}

	if (await emailExists(input.email)) return emailTaken();
	const passwordHash = await hashPassword(input.password);

	let user;
	try {
		user = await User.create({
			email: input.email,
			name: input.name,
			role: input.role,
			merchantId,
			passwordHash,
			createdBy: ctx.actor?.id ?? null,
		});
	} catch (error) {
		// Two requests invited the same email at the same moment: the unique index let one through.
		if (isDuplicateKeyError(error)) return emailTaken();
		throw error;
	}

	await recordActivity({
		ctx,
		action: ActivityActions.USER_CREATED,
		resourceType: ActivityResourceTypes.USER,
		resourceId: user._id,
		merchantId,
		description: `User "${user.name}" created as ${user.role}`,
		changes: { before: null, after: { email: user.email, name: user.name, role: user.role, status: user.status } },
	});
	return created(toPublicUser(user), 'User created');
}

/**
 * GET /core/users/:userId
 * @returns {Promise<object>} ServiceResult, data = User (404 for a user of another merchant)
 */
async function getUser(userId, ctx) {
	const user = await findUserById(userId);
	if (!withinReach(user, ctx)) return userNotFound(userId);
	return ok(user);
}

/**
 * PATCH /core/users/:userId - name, role, status.
 *
 *  - nobody changes their own role or status (403 FORBIDDEN)
 *  - a merchant keeps at least one active owner (409 LAST_OWNER)
 *  - the admin role is neither given nor taken away here: an admin belongs to no merchant, every
 *    other role to exactly one (403 for a non-admin caller, 422 UNPROCESSABLE for an admin)
 *  - a role change and disabling end the user's sessions ($inc tokenVersion)
 *
 * @param {string} userId
 * @param {{ name?: string, role?: string, status?: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = User
 */
async function updateUser(userId, input, ctx) {
	const target = await findUserById(userId);
	if (!withinReach(target, ctx)) return userNotFound(userId);

	return withTeamLock(target.merchantId, async () => {
		// Re-read under the lock: the checks below must see the team as it is now.
		const user = await findUserById(userId);
		if (!withinReach(user, ctx) || user.merchantId !== target.merchantId) return userNotFound(userId);

		const roleChanges = input.role !== undefined && input.role !== user.role;
		const statusChanges = input.status !== undefined && input.status !== user.status;
		if (user._id === ctx.actor?.id && (roleChanges || statusChanges)) {
			return forbidden('You cannot change your own role or status');
		}
		if (roleChanges && (input.role === Roles.ADMIN || user.role === Roles.ADMIN)) {
			if (!ctx.isAdmin) return forbidden('Only a platform admin can manage admin users');
			return fail(
				HttpStatus.UNPROCESSABLE_ENTITY,
				'A user cannot be moved between the admin role and a merchant role. Create a new user instead.',
				ErrorCodes.UNPROCESSABLE
			);
		}

		const disabling = statusChanges && input.status === UserStatus.DISABLED;
		const isActiveOwner = user.role === Roles.OWNER && user.status === UserStatus.ACTIVE;
		if (isActiveOwner && (roleChanges || disabling)) {
			const otherOwners = await countActiveOwners(user.merchantId, { excludeUserId: user._id });
			if (otherOwners === 0) {
				return fail(HttpStatus.CONFLICT, 'A merchant must keep at least one active owner', ErrorCodes.LAST_OWNER);
			}
		}

		const set = {};
		if (input.name !== undefined) set.name = input.name;
		if (roleChanges) set.role = input.role;
		if (statusChanges) set.status = input.status;
		if (Object.keys(set).length === 0) return ok(user, 'User is already up to date');

		const update = { $set: set };
		if (roleChanges || disabling) update.$inc = { tokenVersion: 1 };
		const updated = await User.findOneAndUpdate({ _id: userId }, update, { returnDocument: 'after' }).lean().exec();
		if (!updated) return userNotFound(userId);

		const before = Object.fromEntries(Object.keys(set).map((field) => [field, user[field]]));
		await recordActivity({
			ctx,
			action: disabling ? ActivityActions.USER_DISABLED : ActivityActions.USER_UPDATED,
			resourceType: ActivityResourceTypes.USER,
			resourceId: updated._id,
			merchantId: updated.merchantId ?? null,
			description: disabling ? `User "${updated.name}" disabled` : `User "${updated.name}" updated`,
			changes: { before, after: set },
		});
		return ok(updated, disabling ? 'User disabled' : 'User updated');
	});
}

/**
 * POST /core/users/:userId/reset-password - an owner / admin sets a new password for a user.
 * Every session of that user ends ($inc tokenVersion).
 *
 * @param {string} userId
 * @param {{ newPassword: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = User
 */
async function resetPassword(userId, input, ctx) {
	const target = await findUserById(userId);
	if (!withinReach(target, ctx)) return userNotFound(userId);

	const passwordHash = await hashPassword(input.newPassword);
	const filter = { _id: userId, merchantId: target.merchantId ?? null };
	const updated = await User.findOneAndUpdate(
		filter,
		{ $set: { passwordHash }, $inc: { tokenVersion: 1 } },
		{ returnDocument: 'after' }
	)
		.lean()
		.exec();
	if (!updated) return userNotFound(userId);

	await recordActivity({
		ctx,
		action: ActivityActions.USER_UPDATED,
		resourceType: ActivityResourceTypes.USER,
		resourceId: updated._id,
		merchantId: updated.merchantId ?? null,
		description: `Password of user "${updated.name}" reset`,
		metadata: { passwordReset: true },
	});
	return ok(updated, 'Password reset');
}

/**
 * DELETE /core/users/:userId - nobody deletes themselves (403 FORBIDDEN); the last active owner
 * of a merchant cannot be deleted (409 LAST_OWNER).
 *
 * @param {string} userId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data `{ id }`
 */
async function deleteUser(userId, ctx) {
	const target = await findUserById(userId);
	if (!withinReach(target, ctx)) return userNotFound(userId);
	if (target._id === ctx.actor?.id) return forbidden('You cannot delete your own account');

	return withTeamLock(target.merchantId, async () => {
		const user = await findUserById(userId);
		if (!withinReach(user, ctx) || user.merchantId !== target.merchantId) return userNotFound(userId);

		if (user.role === Roles.OWNER && user.status === UserStatus.ACTIVE) {
			const otherOwners = await countActiveOwners(user.merchantId, { excludeUserId: user._id });
			if (otherOwners === 0) {
				return fail(HttpStatus.CONFLICT, 'A merchant must keep at least one active owner', ErrorCodes.LAST_OWNER);
			}
		}

		const { deletedCount } = await User.deleteOne({ _id: userId }).exec();
		if (deletedCount === 0) return userNotFound(userId);

		await recordActivity({
			ctx,
			action: ActivityActions.USER_DELETED,
			resourceType: ActivityResourceTypes.USER,
			resourceId: user._id,
			merchantId: user.merchantId ?? null,
			description: `User "${user.name}" deleted`,
			changes: { before: { email: user.email, name: user.name, role: user.role, status: user.status }, after: null },
		});
		return ok({ id: user._id }, 'User deleted');
	});
}

Object.assign(module.exports, { listUsers, createUser, getUser, updateUser, resetPassword, deleteUser });
