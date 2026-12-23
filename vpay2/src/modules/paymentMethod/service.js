const { sniffLogoType } = require('./logo.js');
const { isDuplicateKeyError, withTransaction } = require('../../database/index.js');
const GatewayServices = require('../../database/models/gatewayServices.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const PaymentMethod = require('../../database/models/paymentMethod.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { containsFilter, paginate, parsePagination, parseSort } = require('../../shared/utils/pagination.js');
const { created, fail, ok, page } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { MAX_LOGO_BYTES, PaymentMethodKind, ReferencedKinds } = require('../../types/paymentMethodMasters.js');

/**
 * The payment-method masters (docs/CONTRACT.md 13.20): `/core/payment-methods/:kind` with kind
 * cards | upi | banks | wallets. Platform-wide, staff only. No delete: an entry is deactivated.
 */

/** Sortable fields of the list (the schema accepts only these, with or without `-`). */
const SORT_FIELDS = ['code', 'name', 'createdAt'];
/** Fields PATCH may change. */
const UPDATABLE_FIELDS = ['code', 'name', 'active', 'cardType', 'popular'];
/** The fields of the public resource (the logo bytes and the seed marker never leave the service). */
const RESOURCE_FIELDS = [
	'_id',
	'kind',
	'code',
	'name',
	'active',
	'cardType',
	'popular',
	'hasLogo',
	'createdBy',
	'updatedBy',
	'createdAt',
	'updatedAt',
];
/** How long a rename waits for a write that references master codes. */
const LOCK_WAIT_MS = 5000;

/** Where the codes of a referenced kind are used: gateway services path, merchant settings path. */
const REFERENCE_PATHS = Object.freeze({
	[PaymentMethodKind.BANKS]: { gateway: 'banks.code', merchant: 'paymentMethods.netbanking.banks' },
	[PaymentMethodKind.WALLETS]: { gateway: 'wallets.code', merchant: 'paymentMethods.wallet.wallets' },
});

/** @returns {object} the public resource of a stored master */
function toResource(doc) {
	const source = typeof doc?.toObject === 'function' ? doc.toObject() : doc;
	return Object.fromEntries(RESOURCE_FIELDS.map((field) => [field, source[field] ?? null]));
}

/** @private 404 NOT_FOUND */
function masterNotFound(paymentMethodId) {
	return fail(HttpStatus.NOT_FOUND, 'Payment method not found', ErrorCodes.NOT_FOUND, {
		resource: 'PaymentMethod',
		id: paymentMethodId,
	});
}

/** @private 409 PAYMENT_METHOD_ALREADY_EXISTS */
function codeTaken(kind, code, cardType) {
	const label = cardType ? `${code} (${cardType})` : code;
	return fail(
		HttpStatus.CONFLICT,
		`A ${kind} entry "${label}" already exists`,
		ErrorCodes.PAYMENT_METHOD_ALREADY_EXISTS,
		{ kind, code, cardType: cardType ?? null }
	);
}

/** @private the values of `fields` in a document */
function pick(doc, fields) {
	return Object.fromEntries(fields.map((field) => [field, doc?.[field] ?? null]));
}

/** @private records a change of a master (platform-wide: no merchant) */
function masterActivity(ctx, action, master, description, extra, session) {
	return recordActivity({
		ctx,
		action,
		resourceType: ActivityResourceTypes.PAYMENT_METHOD,
		resourceId: master._id,
		merchantId: null,
		description,
		...extra,
		session,
	});
}

/**
 * GET /core/payment-methods/:kind - paginated. `search` is a case-insensitive "contains" match on
 * code or name (taken literally).
 * @param {string} kind PaymentMethodKind
 * @param {object} query validated query (validateListPaymentMethods)
 */
async function listPaymentMethods(kind, query) {
	const { sort } = parseSort(query.sort, SORT_FIELDS, 'name');
	const filter = { kind };
	if (query.search) filter.$or = [{ code: containsFilter(query.search) }, { name: containsFilter(query.search) }];
	if (typeof query.active === 'boolean') filter.active = query.active;
	if (query.cardType) filter.cardType = query.cardType;
	const { page: pageNumber, limit } = parsePagination(query);
	const { items, pagination } = await paginate(PaymentMethod, filter, { page: pageNumber, limit, sort });
	return page(items.map(toResource), pagination);
}

/**
 * GET /core/payment-methods/:kind/options - every ACTIVE entry of the kind, ordered by name (then
 * code); not paginated. `{ code, name }`, plus `cardType` for cards and `popular` for banks.
 * @param {string} kind
 */
async function listPaymentMethodOptions(kind) {
	const masters = await PaymentMethod.find({ kind, active: true })
		.select('code name cardType popular')
		.sort({ name: 1, code: 1, cardType: 1 })
		.lean()
		.exec();
	return ok(
		masters.map((master) => ({
			code: master.code,
			name: master.name,
			...(kind === PaymentMethodKind.CARDS ? { cardType: master.cardType } : {}),
			...(kind === PaymentMethodKind.BANKS ? { popular: master.popular === true } : {}),
		}))
	);
}

/**
 * GET /core/payment-methods/:kind/:paymentMethodId - an id of another kind is a 404.
 * @param {string} kind
 * @param {string} paymentMethodId
 */
async function getPaymentMethod(kind, paymentMethodId) {
	const master = await PaymentMethod.findOne({ _id: paymentMethodId, kind }).lean().exec();
	return master ? ok(toResource(master)) : masterNotFound(paymentMethodId);
}

/**
 * POST /core/payment-methods/:kind
 * @param {string} kind
 * @param {{ code: string, name: string, active: boolean, cardType?: string, popular?: boolean }} input
 *        validated body (validateCreatePaymentMethod); code already upper-case
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function createPaymentMethod(kind, input, ctx) {
	const actorId = ctx.actor?.id ?? null;
	const doc = {
		kind,
		code: input.code,
		name: input.name,
		active: input.active ?? true,
		cardType: kind === PaymentMethodKind.CARDS ? input.cardType : null,
		popular: kind === PaymentMethodKind.BANKS ? input.popular === true : false,
		hasLogo: false,
		createdBy: actorId,
		updatedBy: actorId,
	};
	try {
		const master = await withTransaction(async (session) => {
			const [stored] = await PaymentMethod.create([doc], { session });
			const resource = toResource(stored);
			await masterActivity(
				ctx,
				ActivityActions.PAYMENT_METHOD_CREATED,
				stored,
				`Payment method ${kind}/${stored.code}${stored.cardType ? ` (${stored.cardType})` : ''} created`,
				{ changes: { before: null, after: resource }, metadata: { kind } },
				session
			);
			return resource;
		});
		return created(master, 'Payment method created');
	} catch (error) {
		if (isDuplicateKeyError(error)) return codeTaken(kind, doc.code, doc.cardType);
		throw error;
	}
}

/**
 * Where a bank / wallet code is referenced: the gateways whose services list it and the merchants
 * whose payment methods list it.
 * @returns {Promise<{ gatewayCodes: string[], merchantIds: string[] }>}
 */
async function findCodeReferences(kind, code) {
	const paths = REFERENCE_PATHS[kind];
	if (!paths) return { gatewayCodes: [], merchantIds: [] };
	const [gateways, merchants] = await Promise.all([
		GatewayServices.find({ [paths.gateway]: code })
			.select('gatewayCode')
			.lean()
			.exec(),
		MerchantSettings.find({ [paths.merchant]: code })
			.select('merchantId')
			.limit(50)
			.lean()
			.exec(),
	]);
	return {
		gatewayCodes: gateways.map((doc) => doc.gatewayCode).sort(),
		merchantIds: merchants.map((doc) => doc.merchantId).sort(),
	};
}

/** @private PATCH body of updatePaymentMethod, run under the payment-methods lock when it renames */
async function applyPaymentMethodUpdate(kind, paymentMethodId, input, ctx) {
	const before = await PaymentMethod.findOne({ _id: paymentMethodId, kind }).lean().exec();
	if (!before) return masterNotFound(paymentMethodId);

	if (input.code !== undefined && input.code !== before.code && ReferencedKinds.includes(kind)) {
		const { gatewayCodes, merchantIds } = await findCodeReferences(kind, before.code);
		if (gatewayCodes.length > 0 || merchantIds.length > 0) {
			const users = [
				gatewayCodes.length > 0 ? `the services of ${gatewayCodes.join(', ')}` : null,
				merchantIds.length > 0 ? `the payment methods of ${merchantIds.length} merchant(s)` : null,
			].filter(Boolean);
			return fail(
				HttpStatus.CONFLICT,
				`${before.code} is used by ${users.join(' and ')}: its code cannot be changed`,
				ErrorCodes.PAYMENT_METHOD_IN_USE,
				{ kind, code: before.code, gatewayCodes, merchantIds }
			);
		}
	}

	const set = { updatedBy: ctx.actor?.id ?? null };
	for (const field of UPDATABLE_FIELDS) {
		if (input[field] !== undefined) set[field] = input[field];
	}
	const changed = UPDATABLE_FIELDS.filter((field) => input[field] !== undefined && input[field] !== before[field]);
	try {
		const after = await withTransaction(async (session) => {
			const updated = await PaymentMethod.findOneAndUpdate(
				{ _id: paymentMethodId, kind },
				{ $set: set },
				{ returnDocument: 'after', runValidators: true, session }
			)
				.lean()
				.exec();
			if (!updated) return null;
			await masterActivity(
				ctx,
				ActivityActions.PAYMENT_METHOD_UPDATED,
				updated,
				`Payment method ${kind}/${updated.code} updated${changed.length > 0 ? ` (${changed.join(', ')})` : ''}`,
				{ changes: { before: pick(before, changed), after: pick(updated, changed) }, metadata: { kind } },
				session
			);
			return updated;
		});
		return after ? ok(toResource(after), 'Payment method updated') : masterNotFound(paymentMethodId);
	} catch (error) {
		if (isDuplicateKeyError(error)) {
			return codeTaken(kind, input.code ?? before.code, input.cardType ?? before.cardType);
		}
		throw error;
	}
}

/**
 * PATCH /core/payment-methods/:kind/:paymentMethodId - any of code, name, active, cardType (cards),
 * popular (banks). Deactivating is always allowed. Changing the code of a bank or wallet that
 * gateway services or merchant payment methods list is not (409 PAYMENT_METHOD_IN_USE, details
 * `{ kind, code, gatewayCodes, merchantIds }`; merchantIds lists at most 50). A rename holds the
 * payment-methods lock, which those writes also take.
 * @param {string} kind
 * @param {string} paymentMethodId
 * @param {object} input validated partial body (validateUpdatePaymentMethod)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function updatePaymentMethod(kind, paymentMethodId, input, ctx) {
	const run = () => applyPaymentMethodUpdate(kind, paymentMethodId, input, ctx);
	if (input.code === undefined) return run();
	return lockManager.withLock(lockKey.paymentMethods(), run, { waitMs: LOCK_WAIT_MS });
}

/**
 * PUT /core/payment-methods/:kind/:paymentMethodId/logo - replaces the logo. The type is read from
 * the bytes: PNG, JPEG or WebP only (SVG and anything else -> 400 VALIDATION_ERROR, issue path
 * `logo`); at most 200 KB (the upload middleware already answers 413 above that).
 * @param {string} kind
 * @param {string} paymentMethodId
 * @param {{ buffer: Buffer, size: number }|undefined} file the uploaded file
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function setPaymentMethodLogo(kind, paymentMethodId, file, ctx) {
	const invalid = (message) =>
		fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, { issues: [{ path: 'logo', message }] });
	if (!file?.buffer || file.buffer.length === 0) {
		return invalid('logo is required: send the image as multipart/form-data in the field "logo"');
	}
	if (file.buffer.length > MAX_LOGO_BYTES) return invalid(`logo must be at most ${MAX_LOGO_BYTES} bytes`);
	const contentType = sniffLogoType(file.buffer);
	if (!contentType) return invalid('logo must be a PNG, JPEG or WebP image');

	const before = await PaymentMethod.findOne({ _id: paymentMethodId, kind }).lean().exec();
	if (!before) return masterNotFound(paymentMethodId);
	const logo = { data: file.buffer, contentType, size: file.buffer.length, updatedAt: new Date() };
	const after = await withTransaction(async (session) => {
		const updated = await PaymentMethod.findOneAndUpdate(
			{ _id: paymentMethodId, kind },
			{ $set: { logo, hasLogo: true, updatedBy: ctx.actor?.id ?? null } },
			{ returnDocument: 'after', session }
		)
			.lean()
			.exec();
		if (!updated) return null;
		await masterActivity(
			ctx,
			ActivityActions.PAYMENT_METHOD_LOGO_UPDATED,
			updated,
			`Logo of payment method ${kind}/${updated.code} ${before.hasLogo ? 'replaced' : 'added'}`,
			{ metadata: { kind, contentType, size: logo.size } },
			session
		);
		return updated;
	});
	return after ? ok(toResource(after), 'Logo saved') : masterNotFound(paymentMethodId);
}

/**
 * GET /core/payment-methods/:kind/:paymentMethodId/logo - the logo bytes.
 * @returns {Promise<object>} ServiceResult, data `{ contentType, size, data: Buffer, updatedAt }`;
 *          404 NOT_FOUND (resource `PaymentMethodLogo`) when the entry has no logo
 */
async function getPaymentMethodLogo(kind, paymentMethodId) {
	const master = await PaymentMethod.findOne({ _id: paymentMethodId, kind }).select('+logo').lean().exec();
	if (!master) return masterNotFound(paymentMethodId);
	if (!master.logo?.data) {
		return fail(HttpStatus.NOT_FOUND, 'This payment method has no logo', ErrorCodes.NOT_FOUND, {
			resource: 'PaymentMethodLogo',
			id: paymentMethodId,
		});
	}
	const data = Buffer.isBuffer(master.logo.data) ? master.logo.data : Buffer.from(master.logo.data.buffer);
	return ok({ contentType: master.logo.contentType, size: data.length, data, updatedAt: master.logo.updatedAt });
}

/**
 * DELETE /core/payment-methods/:kind/:paymentMethodId/logo - removes the logo (200 with the entry;
 * an entry without a logo is answered as is, without an activity entry).
 */
async function removePaymentMethodLogo(kind, paymentMethodId, ctx) {
	const before = await PaymentMethod.findOne({ _id: paymentMethodId, kind }).lean().exec();
	if (!before) return masterNotFound(paymentMethodId);
	if (!before.hasLogo) return ok(toResource(before), 'This payment method has no logo');
	const after = await withTransaction(async (session) => {
		const updated = await PaymentMethod.findOneAndUpdate(
			{ _id: paymentMethodId, kind },
			{ $set: { logo: null, hasLogo: false, updatedBy: ctx.actor?.id ?? null } },
			{ returnDocument: 'after', session }
		)
			.lean()
			.exec();
		if (!updated) return null;
		await masterActivity(
			ctx,
			ActivityActions.PAYMENT_METHOD_LOGO_REMOVED,
			updated,
			`Logo of payment method ${kind}/${updated.code} removed`,
			{ metadata: { kind } },
			session
		);
		return updated;
	});
	return after ? ok(toResource(after), 'Logo removed') : masterNotFound(paymentMethodId);
}

/**
 * The masters of one kind with the given codes (any state), by code. Used to check the codes of
 * gateway services and merchant payment methods (call under lockKey.paymentMethods()).
 * @param {string} kind
 * @param {string[]} codes
 * @returns {Promise<Map<string, { code: string, name: string, active: boolean }>>}
 */
async function findMastersByCode(kind, codes) {
	const unique = [...new Set(codes)];
	if (unique.length === 0) return new Map();
	const masters = await PaymentMethod.find({ kind, code: { $in: unique } })
		.select('code name active')
		.lean()
		.exec();
	return new Map(masters.map((master) => [master.code, master]));
}

/**
 * Every master of a kind (active or not), ordered by name - for merges with stored overrides.
 * @param {string} kind
 * @returns {Promise<{ code: string, name: string, active: boolean }[]>}
 */
async function listMastersOfKind(kind) {
	return PaymentMethod.find({ kind }).select('code name active').sort({ name: 1, code: 1 }).lean().exec();
}

Object.assign(module.exports, {
	listPaymentMethods,
	listPaymentMethodOptions,
	getPaymentMethod,
	createPaymentMethod,
	updatePaymentMethod,
	setPaymentMethodLogo,
	getPaymentMethodLogo,
	removePaymentMethodLogo,
	findCodeReferences,
	findMastersByCode,
	listMastersOfKind,
	toResource,
});
