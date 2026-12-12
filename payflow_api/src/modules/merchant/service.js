const { issueMerchantSecret } = require('./credentials.js');
const config = require('../../config.js');
const { findMerchantById, getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const { emailExists, toPublicUser } = require('../../database/dbo/userDBO.js');
const { withTransaction, isDuplicateKeyError, isTransientTransactionError } = require('../../database/index.js');
const ApiKey = require('../../database/models/apiKey.js');
const Gateway = require('../../database/models/gateway.js');
const Merchant = require('../../database/models/merchant.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const User = require('../../database/models/user.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { hashApiKey, hashPassword } = require('../../shared/utils/crypto.js');
const { randomDigits } = require('../../shared/utils/ids.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { ok, created, fail, page: pageResult } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { MerchantStatus, Roles } = require('../../types/roles.js');

const SORT_FIELDS = ['createdAt', 'name'];
const PROFILE_FIELDS = ['name', 'contactEmail', 'legalName', 'website', 'businessType'];
const OPTIONAL_PROFILE_FIELDS = ['legalName', 'website', 'businessType'];
const SLUG_MAX_LENGTH = 60;
const SLUG_FALLBACK = 'merchant';
const MAX_PROVISION_ATTEMPTS = 6;
// A provisioning transaction that collides with another one on a unique value (the user's email,
// the slug) gets a write conflict for as long as the other transaction is open - not a duplicate
// key error. It is re-run for up to this long, so it sees the other side's outcome: committed ->
// duplicate key (handled below), aborted -> it goes through. A fixed attempt count ran out under
// load while the winner was still committing, and the write conflict escaped as a 500.
const PROVISION_CONFLICT_RETRY_MS = 10000;
const SETTINGS_LOCK_WAIT_MS = 5000;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function merchantNotFound(merchantId) {
	return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
		resource: 'Merchant',
		id: merchantId,
	});
}

function emailTaken() {
	return fail(HttpStatus.CONFLICT, 'A user with this email already exists', ErrorCodes.EMAIL_ALREADY_EXISTS);
}

/** A caller scoped to one merchant may only name that merchant. */
function outOfScope(ctx, merchantId) {
	return Boolean(ctx?.merchantId) && ctx.merchantId !== merchantId;
}

/** `Demo Store & Sons` -> `demo-store-sons`; a name without latin letters or digits -> `merchant`. */
function slugify(name) {
	const slug = String(name)
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, SLUG_MAX_LENGTH)
		.replace(/-+$/g, '');
	return slug || SLUG_FALLBACK;
}

/**
 * The slug a new merchant gets: the slugified name, or the name with the next free numeric
 * suffix (`demo-store-2`). The unique index on `slug` has the last word - a caller that loses a
 * race asks again; from the third attempt on the suffix is random so a burst of equal names
 * cannot keep colliding.
 */
async function nextFreeSlug(name, attempt) {
	const base = slugify(name);
	if (attempt > 2) return `${base}-${randomDigits(6)}`;

	const taken = await Merchant.find({ slug: new RegExp(`^${escapeRegExp(base)}(-\\d+)?$`) })
		.select('slug')
		.lean()
		.exec();
	const used = new Set(taken.map((merchant) => merchant.slug));
	if (!used.has(base)) return base;
	let suffix = 2;
	while (used.has(`${base}-${suffix}`)) suffix++;
	return `${base}-${suffix}`;
}

/** Optional profile texts: an empty string means "no value". */
function normalizeProfile(input) {
	const profile = {};
	for (const field of PROFILE_FIELDS) {
		if (input[field] === undefined) continue;
		profile[field] = OPTIONAL_PROFILE_FIELDS.includes(field) && input[field] === '' ? null : input[field];
	}
	return profile;
}

/** The fields of `source` that `shape` names, at every depth (arrays are values). */
function pickLike(source, shape) {
	const output = {};
	for (const [key, value] of Object.entries(shape)) {
		const current = source?.[key];
		output[key] =
			value !== null && typeof value === 'object' && !Array.isArray(value)
				? pickLike(current, value)
				: (current ?? null);
	}
	return output;
}

/** `{ routing: { weights: { cost: 20 } } }` -> `{ 'routing.weights.cost': 20 }` (arrays are values). */
function flatten(input, prefix = '') {
	const output = {};
	for (const [key, value] of Object.entries(input)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
			Object.assign(output, flatten(value, path));
		} else {
			output[path] = value;
		}
	}
	return output;
}

/** The settings as they would be after applying `input` (nested objects merged field by field). */
function mergeSettings(current, input) {
	const routing = input.routing ?? {};
	return {
		defaultCurrency: input.defaultCurrency ?? current.defaultCurrency,
		captureMode: input.captureMode ?? current.captureMode,
		routing: {
			...current.routing,
			...routing,
			weights: { ...current.routing?.weights, ...routing.weights },
		},
		limits: { ...current.limits, ...input.limits },
		pricing: { ...current.pricing, ...input.pricing },
	};
}

/** @returns {{ path: string, message: string }[]} what is inconsistent in the merged settings */
function findSettingsIssues(merged) {
	const issues = [];
	const weights = merged.routing.weights ?? {};
	const weightSum = ['successRate', 'cost', 'latency', 'priority'].reduce((sum, key) => sum + (weights[key] ?? 0), 0);
	if (weightSum <= 0) {
		issues.push({ path: 'routing.weights', message: 'At least one routing weight must be greater than 0' });
	}
	if (merged.limits.minAmount > merged.limits.maxAmount) {
		issues.push({ path: 'limits.minAmount', message: 'limits.minAmount must not be greater than limits.maxAmount' });
	}
	return issues;
}

/**
 * Creates a merchant, its payment configuration (defaults), its first user (role `merchant`) and
 * its merchant secret - in one transaction, with the activity log entries.
 *
 * Used by POST /core/merchants (staff onboard the merchant) and by the seed.
 *
 * @param {object} input
 * @param {string} input.name
 * @param {string} input.contactEmail
 * @param {string|null} [input.legalName]
 * @param {string|null} [input.website]
 * @param {string|null} [input.businessType]
 * @param {{ email: string, name: string, password: string }} input.firstUser required
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ fixedSecret?: string|null }} [options] fixedSecret: a known secret for local
 *        development (the seed); refused in production
 * @returns {Promise<object>} ServiceResult 201; data `{ merchant, settings, user, credentials }`
 *          with `user` without `passwordHash` and `credentials = { mid, secret, prefix, last4 }` -
 *          the only time the plain secret is returned. Failures: 400 VALIDATION_ERROR (no
 *          firstUser), 409 EMAIL_ALREADY_EXISTS, 409 CONFLICT (slug, or fixedSecret in use).
 */
async function provisionMerchant(input, ctx, { fixedSecret } = {}) {
	const firstUser = input.firstUser ?? null;
	if (!firstUser) {
		return fail(HttpStatus.BAD_REQUEST, 'firstUser is required', ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'firstUser', message: 'firstUser is required' }],
		});
	}
	if (fixedSecret && (await ApiKey.exists({ keyHash: hashApiKey(fixedSecret) }))) {
		return fail(HttpStatus.CONFLICT, 'This merchant secret is already in use', ErrorCodes.CONFLICT);
	}
	const profile = normalizeProfile(input);
	// Hashed once, outside the transaction: it is slow on purpose and the body may run again.
	const passwordHash = await hashPassword(firstUser.password);

	for (let attempt = 1; attempt <= MAX_PROVISION_ATTEMPTS; attempt++) {
		if (await emailExists(firstUser.email)) return emailTaken();
		const slug = await nextFreeSlug(profile.name, attempt);

		try {
			const provisioned = await withTransaction(
				async (session) => {
					const [merchant] = await Merchant.create([{ ...profile, slug }], { session });
					const [settings] = await MerchantSettings.create(
						[
							{
								merchantId: merchant._id,
								pricing: { platformFeeBps: config.platform.defaultFeeBps, platformFeeFixed: 0 },
							},
						],
						{ session }
					);
					const [user] = await User.create(
						[
							{
								email: firstUser.email,
								name: firstUser.name,
								role: Roles.MERCHANT,
								merchantId: merchant._id,
								passwordHash,
								createdBy: ctx?.actor?.id ?? null,
							},
						],
						{ session }
					);
					const { apiKey, secret } = await issueMerchantSecret(merchant._id, ctx, { session, fixedSecret });

					await recordActivity({
						ctx,
						session,
						action: ActivityActions.MERCHANT_CREATED,
						resourceType: ActivityResourceTypes.MERCHANT,
						resourceId: merchant._id,
						merchantId: merchant._id,
						description: `Merchant "${merchant.name}" created`,
						changes: { before: null, after: { name: merchant.name, slug: merchant.slug, status: merchant.status } },
						metadata: { secretPrefix: apiKey.prefix, secretLast4: apiKey.last4 },
					});
					await recordActivity({
						ctx,
						session,
						action: ActivityActions.USER_CREATED,
						resourceType: ActivityResourceTypes.USER,
						resourceId: user._id,
						merchantId: merchant._id,
						description: `User "${user.name}" created as ${user.role}`,
						changes: { before: null, after: { email: user.email, name: user.name, role: user.role } },
					});

					return {
						merchant: merchant.toObject(),
						settings: settings.toObject(),
						user: toPublicUser(user),
						credentials: { mid: merchant._id, secret, prefix: apiKey.prefix, last4: apiKey.last4 },
					};
				},
				{ maxRetryTimeMS: PROVISION_CONFLICT_RETRY_MS }
			);
			return created(provisioned, 'Merchant created. Copy the merchant secret now: it will not be shown again.');
		} catch (error) {
			// A unique index refused the insert: the user's email (somebody registered it in the
			// meantime -> conflict) or the slug (another merchant took it -> next attempt). A write
			// conflict still left after the retry budget is the same collision with a transaction
			// that has not finished yet: it is handled the same way and never surfaces as a 500.
			if (!isDuplicateKeyError(error) && !isTransientTransactionError(error)) throw error;
			if (await emailExists(firstUser.email)) return emailTaken();
		}
	}

	if (await emailExists(firstUser.email)) return emailTaken();
	return fail(
		HttpStatus.CONFLICT,
		'A merchant with a very similar name is being created right now. Retry in a moment.',
		ErrorCodes.CONFLICT
	);
}

/**
 * GET /core/merchants - every merchant of the platform (admin). The list is NOT narrowed by the
 * admin's selected merchant: it is what the merchant selector of the panel is filled from.
 *
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, status?: string[], q?: string }} query
 * @returns {Promise<object>} ServiceResult page of Merchant
 */
async function listMerchants(query = {}) {
	const { page, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, SORT_FIELDS);
	if (!sort) {
		return fail(HttpStatus.BAD_REQUEST, `sort must be one of: ${SORT_FIELDS.join(', ')}`, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'sort', message: `sort must be one of: ${SORT_FIELDS.join(', ')}` }],
		});
	}

	const filter = { ...dateRangeFilter(query.from, query.to) };
	if (query.status?.length) filter.status = { $in: query.status };
	if (query.q) {
		const pattern = new RegExp(escapeRegExp(query.q), 'i');
		filter.$or = [{ name: pattern }, { slug: pattern }, { contactEmail: pattern }];
	}

	const { items, pagination } = await paginate(Merchant, filter, { page, limit, sort });
	return pageResult(items, pagination);
}

/**
 * POST /core/merchants - staff onboard a merchant with its first user; the response carries the
 * merchant secret once.
 *
 * @param {object} input validated body `{ name, contactEmail, legalName?, website?, businessType?, firstUser }`
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201, data `{ merchant, settings, user, credentials }`
 */
async function createMerchant(input, ctx) {
	return provisionMerchant(input, ctx);
}

/**
 * GET /core/merchants/:merchantId
 * @returns {Promise<object>} ServiceResult, data = Merchant with `settings`
 */
async function getMerchant(merchantId, ctx) {
	if (outOfScope(ctx, merchantId)) return merchantNotFound(merchantId);
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const settings = await getMerchantSettings(merchantId);
	return ok({ ...merchant, settings });
}

/**
 * PATCH /core/merchants/:merchantId - the merchant profile. The slug never changes.
 *
 * @param {string} merchantId
 * @param {object} input any of `{ name, contactEmail, legalName, website, businessType }`
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = Merchant
 */
async function updateMerchant(merchantId, input, ctx) {
	if (outOfScope(ctx, merchantId)) return merchantNotFound(merchantId);
	const set = normalizeProfile(input);
	const before = await Merchant.findOneAndUpdate({ _id: merchantId }, { $set: set }, { returnDocument: 'before' })
		.lean()
		.exec();
	if (!before) return merchantNotFound(merchantId);
	const merchant = await findMerchantById(merchantId);

	await recordActivity({
		ctx,
		action: ActivityActions.MERCHANT_UPDATED,
		resourceType: ActivityResourceTypes.MERCHANT,
		resourceId: merchantId,
		merchantId,
		description: `Merchant profile of "${merchant.name}" updated`,
		changes: { before: pickLike(before, set), after: pickLike(merchant, set) },
	});
	return ok(merchant, 'Merchant updated');
}

/**
 * PATCH /core/merchants/:merchantId/status - activate or suspend (admin). A suspended merchant's
 * users and API keys are refused by the authentication middleware from the next request on.
 *
 * @param {string} merchantId
 * @param {{ status: string, reason?: string|null }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = Merchant
 */
async function updateMerchantStatus(merchantId, input, ctx) {
	// Guarded update: of two concurrent identical requests only one changes the status (and logs).
	const before = await Merchant.findOneAndUpdate(
		{ _id: merchantId, status: { $ne: input.status } },
		{ $set: { status: input.status } },
		{ returnDocument: 'before' }
	)
		.lean()
		.exec();

	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	if (!before) return ok(merchant, `Merchant is already ${input.status}`);

	const suspended = input.status === MerchantStatus.SUSPENDED;
	await recordActivity({
		ctx,
		action: ActivityActions.MERCHANT_STATUS_CHANGED,
		resourceType: ActivityResourceTypes.MERCHANT,
		resourceId: merchantId,
		merchantId,
		description: `Merchant "${merchant.name}" ${suspended ? 'suspended' : 'activated'}`,
		changes: { before: { status: before.status }, after: { status: merchant.status } },
		metadata: { reason: input.reason || null },
	});
	return ok(merchant, suspended ? 'Merchant suspended' : 'Merchant activated');
}

/**
 * GET /core/merchants/:merchantId/settings - the payment configuration of the merchant.
 * @returns {Promise<object>} ServiceResult, data = MerchantSettings
 */
async function getSettings(merchantId, ctx) {
	if (outOfScope(ctx, merchantId)) return merchantNotFound(merchantId);
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	return ok(await getMerchantSettings(merchantId));
}

/**
 * PATCH /core/merchants/:merchantId/settings - partial update; nested objects are merged field
 * by field (`enabledGateways` is replaced as a whole).
 *
 *  - `pricing` may be changed by a platform admin only (403 FORBIDDEN)
 *  - the merged result must be consistent (422 UNPROCESSABLE): a routing weight above 0,
 *    limits.minAmount <= limits.maxAmount, enabledGateways naming existing gateways
 *
 * Read - merge - check - write runs under the merchant-settings lock, so two concurrent partial
 * updates cannot combine into an inconsistent configuration.
 *
 * @param {string} merchantId
 * @param {object} input validated partial settings
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = MerchantSettings
 */
async function updateSettings(merchantId, input, ctx) {
	if (outOfScope(ctx, merchantId)) return merchantNotFound(merchantId);
	if (input.pricing && !ctx?.isStaff) {
		return fail(HttpStatus.FORBIDDEN, 'Only a platform admin can change the pricing', ErrorCodes.FORBIDDEN);
	}
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);

	const requestedGateways = input.routing?.enabledGateways ?? [];
	if (requestedGateways.length > 0) {
		const existing = await Gateway.find({ code: { $in: requestedGateways } })
			.select('code')
			.lean()
			.exec();
		const known = new Set(existing.map((gateway) => gateway.code));
		const unknown = requestedGateways.filter((code) => !known.has(code));
		if (unknown.length > 0) {
			return fail(
				HttpStatus.UNPROCESSABLE_ENTITY,
				`Unknown gateway(s): ${unknown.join(', ')}`,
				ErrorCodes.UNPROCESSABLE,
				{ issues: [{ path: 'routing.enabledGateways', message: `Unknown gateway(s): ${unknown.join(', ')}` }] }
			);
		}
	}

	return lockManager.withLock(
		lockKey.merchantSettings(merchantId),
		async () => {
			const current = await getMerchantSettings(merchantId);
			const issues = findSettingsIssues(mergeSettings(current, input));
			if (issues.length > 0) {
				return fail(HttpStatus.UNPROCESSABLE_ENTITY, issues[0].message, ErrorCodes.UNPROCESSABLE, { issues });
			}

			const updated = await MerchantSettings.findOneAndUpdate(
				{ merchantId },
				{ $set: { ...flatten(input), updatedBy: ctx?.actor?.id ?? null } },
				{ returnDocument: 'after', runValidators: true }
			)
				.lean()
				.exec();

			await recordActivity({
				ctx,
				action: ActivityActions.MERCHANT_SETTINGS_UPDATED,
				resourceType: ActivityResourceTypes.MERCHANT_SETTINGS,
				resourceId: updated._id,
				merchantId,
				description: `Payment configuration of "${merchant.name}" updated`,
				changes: { before: pickLike(current, input), after: pickLike(updated, input) },
			});
			return ok(updated, 'Payment configuration updated');
		},
		{ waitMs: SETTINGS_LOCK_WAIT_MS }
	);
}

Object.assign(module.exports, {
	provisionMerchant,
	listMerchants,
	createMerchant,
	getMerchant,
	updateMerchant,
	updateMerchantStatus,
	getSettings,
	updateSettings,
});
