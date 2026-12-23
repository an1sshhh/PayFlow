const { countActiveSuperAdmins, emailExists, findUserById, toPublicUser } = require('../../database/dbo/userDBO.js');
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
const { MerchantStatus, Roles, UserStatus, isStaffRole } = require('../../types/roles.js');

const SORT_FIELDS = ['createdAt', 'name', 'email'];
const SUPER_ADMIN_LOCK_WAIT_MS = 5000;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Serializes every change that can take a super admin away (role change, disabling, deleting).
 * Without it two requests could each demote "the other" super admin and leave none.
 */
const SUPER_ADMIN_LOCK_KEY = 'users:super_admins';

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
 * May the caller see / touch this user at all? Only staff reach users; a staff member who selected
 * a merchant only reaches that merchant's users. (Changing staff users is a separate, stricter
 * rule: see staffChangeForbidden.)
 */
function withinReach(user, ctx) {
	if (!user) return false;
	if (!ctx.isStaff) return false;
	if (ctx.merchantId && user.merchantId !== ctx.merchantId) return false;
	return true;
}

/** Only a super admin creates, edits, resets or deletes staff users (admins included). */
function staffChangeForbidden() {
	return forbidden('Only a Super Admin can manage staff users');
}

function lastSuperAdmin() {
	return fail(HttpStatus.CONFLICT, 'At least one active Super Admin must remain', ErrorCodes.LAST_SUPER_ADMIN);
}

/**
 * Runs `fn` under the super admin lock when the user is staff, else directly. Every staff user is
 * or can become a super admin (promotion), so all their mutations serialize with the demotion,
 * disabling and deletion of the last super admin. The decision uses the pre-lock role, which is
 * safe: a user never moves between staff and merchant roles (422).
 */
function withSuperAdminLock(user, fn) {
	if (!isStaffRole(user.role)) return fn();
	return lockManager.withLock(SUPER_ADMIN_LOCK_KEY, fn, { waitMs: SUPER_ADMIN_LOCK_WAIT_MS });
}

/**
 * GET /core/users - staff only: the users of the selected merchant, or everybody (staff users
 * included) when no merchant is selected.
 *
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, role?: string[],
 *           status?: string[], q?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult page of User
 */
async function listUsers(query, ctx) {
	if (!ctx.isStaff) return forbidden('Only staff can list users');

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
 * POST /core/users - create a user (the creator sets the first password).
 *
 *  - a staff role (super_admin, admin) needs a super admin caller and has no merchant
 *  - a merchant user needs a `merchantId` (validated before) of an existing, ACTIVE merchant;
 *    any staff member creates those
 *
 * @param {{ email: string, name: string, role: string, password: string, merchantId?: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201, data = User. Failures: 409 EMAIL_ALREADY_EXISTS,
 *          403 FORBIDDEN, 404 MERCHANT_NOT_FOUND, 409 MERCHANT_SUSPENDED.
 */
async function createUser(input, ctx) {
	if (!ctx.isStaff) return forbidden('Only staff can create users');

	let merchantId = null;
	if (isStaffRole(input.role)) {
		if (!ctx.isSuperAdmin) return staffChangeForbidden();
	} else {
		merchantId = input.merchantId;
		const merchant = await Merchant.findOne({ _id: merchantId }).select('status').lean().exec();
		if (!merchant) {
			return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
				resource: 'Merchant',
				id: merchantId,
			});
		}
		if (merchant.status !== MerchantStatus.ACTIVE) {
			return fail(HttpStatus.CONFLICT, 'Merchant is suspended', ErrorCodes.MERCHANT_SUSPENDED);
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
 *  - a user whose current or target role is staff can only be changed by a super admin (403)
 *  - a user cannot be moved between a staff role and `merchant` (422 UNPROCESSABLE): create a new user
 *  - the last active super admin cannot be demoted or disabled (409 LAST_SUPER_ADMIN)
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
	if ((isStaffRole(target.role) || isStaffRole(input.role)) && !ctx.isSuperAdmin) return staffChangeForbidden();

	return withSuperAdminLock(target, async () => {
		// Re-read under the lock: the checks below must see the platform as it is now.
		const user = await findUserById(userId);
		if (!withinReach(user, ctx)) return userNotFound(userId);
		if (isStaffRole(user.role) && !ctx.isSuperAdmin) return staffChangeForbidden();

		const roleChanges = input.role !== undefined && input.role !== user.role;
		const statusChanges = input.status !== undefined && input.status !== user.status;
		if (roleChanges && isStaffRole(input.role) !== isStaffRole(user.role)) {
			return fail(
				HttpStatus.UNPROCESSABLE_ENTITY,
				'A user cannot be moved between a staff role and a merchant role. Create a new user instead.',
				ErrorCodes.UNPROCESSABLE
			);
		}

		const disabling = statusChanges && input.status === UserStatus.DISABLED;
		const isActiveSuperAdmin = user.role === Roles.SUPER_ADMIN && user.status === UserStatus.ACTIVE;
		if (isActiveSuperAdmin && (roleChanges || disabling)) {
			const others = await countActiveSuperAdmins({ excludeUserId: user._id });
			if (others === 0) return lastSuperAdmin();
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
 * POST /core/users/:userId/reset-password - staff set a new password for a user (a staff user's
 * password only by a super admin). Every session of that user ends ($inc tokenVersion).
 *
 * @param {string} userId
 * @param {{ newPassword: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = User
 */
async function resetPassword(userId, input, ctx) {
	const target = await findUserById(userId);
	if (!withinReach(target, ctx)) return userNotFound(userId);
	if (isStaffRole(target.role) && !ctx.isSuperAdmin) return staffChangeForbidden();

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
 * DELETE /core/users/:userId - a staff user only by a super admin (403); the last active super
 * admin cannot be deleted (409 LAST_SUPER_ADMIN).
 *
 * @param {string} userId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data `{ id }`
 */
async function deleteUser(userId, ctx) {
	const target = await findUserById(userId);
	if (!withinReach(target, ctx)) return userNotFound(userId);
	if (isStaffRole(target.role) && !ctx.isSuperAdmin) return staffChangeForbidden();

	return withSuperAdminLock(target, async () => {
		const user = await findUserById(userId);
		if (!withinReach(user, ctx)) return userNotFound(userId);
		if (isStaffRole(user.role) && !ctx.isSuperAdmin) return staffChangeForbidden();

		if (user.role === Roles.SUPER_ADMIN && user.status === UserStatus.ACTIVE) {
			const others = await countActiveSuperAdmins({ excludeUserId: user._id });
			if (others === 0) return lastSuperAdmin();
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
