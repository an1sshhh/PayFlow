const ApiError = require('../core/ApiError.js');
const Merchant = require('../database/models/merchant.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { hasMerchantAccess } = require('../types/permissions.js');
const { isStaffRole } = require('../types/roles.js');
const { StepStatus } = require('../types/stepStatus.js');

const MERCHANT_HEADER = 'x-merchant-id';

/** @returns {string|null} merchant named by the request: `X-Merchant-Id` header, else `?merchantId=` */
function requestedMerchantId(req) {
	const header = req.get(MERCHANT_HEADER);
	if (typeof header === 'string' && header.trim() !== '') return header.trim();
	const query = req.query?.merchantId;
	if (typeof query === 'string' && query.trim() !== '') return query.trim();
	return null;
}

function denied(req, message, details) {
	AppLogger.warn(
		{
			step: StepStatus.ACCESS_DENIED,
			reqId: req.requestId,
			apiEndPoint: `${req.method} ${req.originalUrl.split('?')[0]}`,
		},
		{ actor: req.actor, ...details }
	);
	return ApiError.forbidden(message, ErrorCodes.FORBIDDEN);
}

/**
 * Role check + merchant scoping for panel routes. Use after authenticate:
 *
 *   router.get('/', authenticate, requireRole(...RoleSets.ALL), controller.listPayments);
 *
 * 1. The user's role must be one of `roles` (else 403 FORBIDDEN).
 * 2. `req.merchantId` is set to the merchant the request may touch:
 *      merchant                    -> always their own merchant. Naming another one through
 *                                     `X-Merchant-Id` or `?merchantId=` is a 403 FORBIDDEN.
 *      super_admin / admin         -> the merchant named by `X-Merchant-Id` / `?merchantId=`
 *                                     (404 MERCHANT_NOT_FOUND when it does not exist), or
 *                                     null = all merchants.
 *
 * Services receive req.merchantId and MUST filter by it whenever it is not null - that is what
 * keeps a user from ever reaching another merchant's data.
 *
 * @param {...(string|string[])} roles Roles values or RoleSets
 */
function requireRole(...roles) {
	const allowed = roles.flat();
	return async function roleAccessCheck(req, res, next) {
		try {
			if (!req.user) {
				throw ApiError.unauthorized('Authentication is required', ErrorCodes.UNAUTHENTICATED);
			}
			if (!allowed.includes(req.user.role)) {
				throw denied(req, 'Your role is not allowed to perform this action', { role: req.user.role, allowed });
			}

			const requested = requestedMerchantId(req);
			if (isStaffRole(req.user.role)) {
				if (requested) {
					const exists = await Merchant.exists({ _id: requested });
					if (!exists) {
						throw ApiError.notFound('Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
							resource: 'Merchant',
							id: requested,
						});
					}
				}
				req.merchantId = requested;
			} else {
				if (requested && requested !== req.user.merchantId) {
					throw denied(req, 'You do not have access to this merchant', { requested });
				}
				req.merchantId = req.user.merchantId;
			}
			return next();
		} catch (error) {
			return next(error);
		}
	};
}

/**
 * For endpoints that cannot work without a merchant (create payment, create rule, create API
 * key ...): a staff user who did not name one gets 400 MERCHANT_REQUIRED. Use after requireRole.
 */
function requireMerchantScope(req, res, next) {
	if (!req.merchantId) {
		return next(
			ApiError.badRequest(
				'Select a merchant for this action (X-Merchant-Id header or merchantId query parameter)',
				ErrorCodes.MERCHANT_REQUIRED
			)
		);
	}
	return next();
}

/**
 * For routes with the merchant in the path (`/core/merchants/:merchantId/...`): the path
 * parameter becomes the scope. Merchant users may only name their own merchant (403 otherwise).
 * Use after requireRole.
 * @param {string} [param] name of the path parameter
 */
function scopeToMerchantParam(param = 'merchantId') {
	return function merchantParamScope(req, res, next) {
		const merchantId = req.params?.[param];
		if (!req.user) return next(ApiError.unauthorized('Authentication is required', ErrorCodes.UNAUTHENTICATED));
		if (!isStaffRole(req.user.role) && merchantId !== req.user.merchantId) {
			return next(denied(req, 'You do not have access to this merchant', { requested: merchantId }));
		}
		req.merchantId = merchantId;
		return next();
	};
}

/** @returns {boolean} true for staff (super_admin or admin) */
function isStaff(req) {
	return isStaffRole(req.user?.role);
}

/** @returns {object} Mongo filter for the request's scope: `{ merchantId }`, or `{}` for unscoped staff */
function merchantFilter(req) {
	return req.merchantId ? { merchantId: req.merchantId } : {};
}

/**
 * Guards a resource that was loaded by id: when the request is scoped to a merchant and the
 * resource belongs to another one, it is reported as NOT FOUND (its existence is not revealed).
 * @param {import('express').Request|{ merchantId: string|null }} scope req, or a RequestContext
 * @param {string|null|undefined} resourceMerchantId
 * @param {string} [resource] name for the error details, e.g. 'Payment'
 * @param {string} [id]
 * @throws {ApiError} 404 NOT_FOUND
 */
function assertMerchantAccess(scope, resourceMerchantId, resource = 'Resource', id = undefined) {
	if (scope?.merchantId && resourceMerchantId !== scope.merchantId) {
		throw ApiError.notFound(`${resource} not found`, ErrorCodes.NOT_FOUND, { resource, id });
	}
}

function requireMerchantAccess(key) {
	return (req, res, next) => {
		if (!isStaffRole(req.user.role) && !hasMerchantAccess(req.merchantAccess, key)) {
			return next(denied(req, 'Merchant permission required', { permission: key }));
		}
		return next();
	};
}

module.exports = {
	requireMerchantAccess,
	requireRole,
	requireMerchantScope,
	scopeToMerchantParam,
	isStaff,
	merchantFilter,
	assertMerchantAccess,
	requestedMerchantId,
};
