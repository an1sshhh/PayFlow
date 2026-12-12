const config = require('../../config.js');
const { withTransaction } = require('../../database/index.js');
const ApiKey = require('../../database/models/apiKey.js');
const { lockManager } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { generateApiKey } = require('../../shared/utils/crypto.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { ok, created, fail, page: pageResult } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { ApiKeyStatus } = require('../../types/roles.js');

const SORT_FIELDS = ['createdAt', 'name', 'lastUsedAt'];
const HOUR_MS = 60 * 60 * 1000;
const KEY_LOCK_WAIT_MS = 5000;

/**
 * Serializes creating and rotating the keys of one merchant, so the active-key limit holds under
 * concurrent requests and a key is never rotated twice.
 */
const merchantKeysLock = (merchantId) => `api-keys:${merchantId}`;

function keyNotFound(keyId) {
	return fail(HttpStatus.NOT_FOUND, 'API key not found', ErrorCodes.NOT_FOUND, { resource: 'ApiKey', id: keyId });
}

/** Filter of one key inside the caller's scope: another merchant's key is simply not found. */
function scopedKeyFilter(keyId, ctx) {
	return ctx.merchantId ? { _id: keyId, merchantId: ctx.merchantId } : { _id: keyId };
}

/** A key that still authenticates: ACTIVE and not past its expiry. */
function usableKeyFilter(merchantId, now) {
	return { merchantId, status: ApiKeyStatus.ACTIVE, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] };
}

/** The stored key without its hash, as a plain object. */
function toPublicKey(apiKey) {
	const plain = typeof apiKey.toObject === 'function' ? apiKey.toObject() : { ...apiKey };
	delete plain.keyHash;
	return plain;
}

/**
 * GET /core/api-keys - the keys of the caller's merchant (admin: of the selected merchant, or of
 * all merchants). Only prefix and last 4 characters identify a key; the secret is never listed.
 *
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, status?: string[] }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult page of ApiKey
 */
async function listApiKeys(query, ctx) {
	if (!ctx.isAdmin && !ctx.merchantId) {
		return fail(HttpStatus.FORBIDDEN, 'You do not have access to this merchant', ErrorCodes.FORBIDDEN);
	}

	const { page, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, SORT_FIELDS);
	if (!sort) {
		return fail(HttpStatus.BAD_REQUEST, `sort must be one of: ${SORT_FIELDS.join(', ')}`, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'sort', message: `sort must be one of: ${SORT_FIELDS.join(', ')}` }],
		});
	}

	const filter = { ...dateRangeFilter(query.from, query.to) };
	if (ctx.merchantId) filter.merchantId = ctx.merchantId;
	if (query.status?.length) filter.status = { $in: query.status };

	const { items, pagination } = await paginate(ApiKey, filter, { page, limit, sort });
	return pageResult(items, pagination);
}

/**
 * POST /core/api-keys - generate a key for the merchant. The secret is part of this response
 * only: just its SHA-256 is stored, so it can never be shown again.
 *
 * @param {string} merchantId the scope of the request (requireMerchantScope guarantees one)
 * @param {{ name: string, expiresAt?: Date|null }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201, data = ApiKey + `secret`.
 *          Failure: 422 API_KEY_LIMIT_REACHED.
 */
async function createApiKey(merchantId, input, ctx) {
	if (!merchantId) {
		return fail(HttpStatus.BAD_REQUEST, 'Select a merchant for this action', ErrorCodes.MERCHANT_REQUIRED);
	}
	const limit = config.apiKeys.maxActivePerMerchant;

	return lockManager.withLock(
		merchantKeysLock(merchantId),
		async () => {
			const active = await ApiKey.countDocuments(usableKeyFilter(merchantId, new Date())).exec();
			if (active >= limit) {
				return fail(
					HttpStatus.UNPROCESSABLE_ENTITY,
					`A merchant can have at most ${limit} active API keys. Revoke one first.`,
					ErrorCodes.API_KEY_LIMIT_REACHED,
					{ limit, active }
				);
			}

			const generated = generateApiKey();
			const apiKey = await ApiKey.create({
				merchantId,
				name: input.name,
				keyHash: generated.keyHash,
				prefix: generated.prefix,
				last4: generated.last4,
				expiresAt: input.expiresAt ?? null,
				createdBy: ctx.actor?.id ?? null,
			});

			await recordActivity({
				ctx,
				action: ActivityActions.API_KEY_CREATED,
				resourceType: ActivityResourceTypes.API_KEY,
				resourceId: apiKey._id,
				merchantId,
				description: `API key "${apiKey.name}" created`,
				changes: {
					before: null,
					after: { name: apiKey.name, prefix: apiKey.prefix, last4: apiKey.last4, expiresAt: apiKey.expiresAt },
				},
			});
			return created(
				{ ...toPublicKey(apiKey), secret: generated.secret },
				'API key created. Copy the secret now: it cannot be shown again.'
			);
		},
		{ waitMs: KEY_LOCK_WAIT_MS }
	);
}

/**
 * POST /core/api-keys/:keyId/rotate - replaces a key: a new key (same name, `rotatedFromId` =
 * the old key) is created and the old one keeps working for `expireOldInHours` (0 = it is
 * revoked at once), so the merchant can switch over without downtime. The new key and the
 * change of the old one commit together.
 *
 * @param {string} keyId
 * @param {{ expireOldInHours?: number }} input 0-168, default = the configured grace period (24 h)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201, data = the new ApiKey + `secret`.
 *          Failures: 404 NOT_FOUND, 409 CONFLICT (the key is not active, or was already rotated).
 */
async function rotateApiKey(keyId, input, ctx) {
	const target = await ApiKey.findOne(scopedKeyFilter(keyId, ctx)).lean().exec();
	if (!target) return keyNotFound(keyId);

	const graceHours = input.expireOldInHours ?? Math.round(config.apiKeys.rotationGraceMs / HOUR_MS);

	return lockManager.withLock(
		merchantKeysLock(target.merchantId),
		() =>
			withTransaction(async (session) => {
				const now = new Date();
				const old = await ApiKey.findOne({ _id: keyId, merchantId: target.merchantId }).session(session).lean().exec();
				if (!old) return keyNotFound(keyId);

				const expired = old.expiresAt && new Date(old.expiresAt).getTime() <= now.getTime();
				if (old.status !== ApiKeyStatus.ACTIVE || expired) {
					return fail(HttpStatus.CONFLICT, 'Only an active API key can be rotated', ErrorCodes.CONFLICT, {
						status: old.status,
						expired: Boolean(expired),
					});
				}
				const successor = await ApiKey.findOne({ merchantId: old.merchantId, rotatedFromId: old._id })
					.session(session)
					.select('_id')
					.lean()
					.exec();
				if (successor) {
					return fail(HttpStatus.CONFLICT, 'This API key has already been rotated', ErrorCodes.CONFLICT, {
						rotatedToId: successor._id,
					});
				}

				const generated = generateApiKey();
				const [fresh] = await ApiKey.create(
					[
						{
							merchantId: old.merchantId,
							name: old.name,
							keyHash: generated.keyHash,
							prefix: generated.prefix,
							last4: generated.last4,
							rotatedFromId: old._id,
							createdBy: ctx.actor?.id ?? null,
						},
					],
					{ session }
				);

				let retire;
				if (graceHours === 0) {
					retire = { status: ApiKeyStatus.REVOKED, revokedAt: now, revokedBy: ctx.actor?.id ?? null };
				} else {
					// Never extends an expiry the key already had.
					const graceEnd = new Date(now.getTime() + graceHours * HOUR_MS);
					const currentEnd = old.expiresAt ? new Date(old.expiresAt) : null;
					retire = { expiresAt: currentEnd && currentEnd < graceEnd ? currentEnd : graceEnd };
				}
				await ApiKey.updateOne({ _id: old._id }, { $set: retire }, { session }).exec();

				await recordActivity({
					ctx,
					session,
					action: ActivityActions.API_KEY_ROTATED,
					resourceType: ActivityResourceTypes.API_KEY,
					resourceId: old._id,
					merchantId: old.merchantId,
					description: `API key "${old.name}" rotated`,
					changes: {
						before: { status: old.status, expiresAt: old.expiresAt },
						after: { status: retire.status ?? old.status, expiresAt: retire.expiresAt ?? old.expiresAt },
					},
					metadata: { newKeyId: fresh._id, newKeyPrefix: fresh.prefix, expireOldInHours: graceHours },
				});
				return created(
					{ ...toPublicKey(fresh), secret: generated.secret },
					'API key rotated. Copy the new secret now: it cannot be shown again.'
				);
			}),
		{ waitMs: KEY_LOCK_WAIT_MS }
	);
}

/**
 * DELETE /core/api-keys/:keyId - revoke a key: it stops authenticating at once. Revoking a
 * revoked key changes nothing and answers 200 with the key.
 *
 * @param {string} keyId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data = ApiKey (`REVOKED`). Failure: 404 NOT_FOUND.
 */
async function revokeApiKey(keyId, ctx) {
	const filter = scopedKeyFilter(keyId, ctx);
	// Guarded update: of two concurrent revocations only one changes the key (and logs).
	const revoked = await ApiKey.findOneAndUpdate(
		{ ...filter, status: ApiKeyStatus.ACTIVE },
		{ $set: { status: ApiKeyStatus.REVOKED, revokedAt: new Date(), revokedBy: ctx.actor?.id ?? null } },
		{ returnDocument: 'after' }
	)
		.lean()
		.exec();

	if (!revoked) {
		const existing = await ApiKey.findOne(filter).lean().exec();
		if (!existing) return keyNotFound(keyId);
		return ok(existing, 'API key is already revoked');
	}

	await recordActivity({
		ctx,
		action: ActivityActions.API_KEY_REVOKED,
		resourceType: ActivityResourceTypes.API_KEY,
		resourceId: revoked._id,
		merchantId: revoked.merchantId,
		description: `API key "${revoked.name}" revoked`,
		changes: { before: { status: ApiKeyStatus.ACTIVE }, after: { status: revoked.status } },
	});
	return ok(revoked, 'API key revoked');
}

Object.assign(module.exports, { listApiKeys, createApiKey, rotateApiKey, revokeApiKey });
