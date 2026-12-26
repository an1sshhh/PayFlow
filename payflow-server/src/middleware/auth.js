const ApiError = require('../core/ApiError.js');
const Merchant = require('../database/models/merchant.js');
const User = require('../database/models/user.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { verifyAccessToken } = require('../shared/utils/jwt.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { ActorType, MerchantStatus, UserStatus, isStaffRole } = require('../types/roles.js');
const { StepStatus } = require('../types/stepStatus.js');

function extractBearerToken(req) {
	const authorization = req.get('authorization');
	if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return null;
	const token = authorization.slice(7).trim();
	return token === '' ? null : token;
}

/**
 * Authentication of the panel-facing API (`/core`): `Authorization: Bearer <access JWT>`.
 *
 * The token only identifies the user. Role, merchant and status are read from the database on
 * every request, and the token's `tv` claim must equal User.tokenVersion - so disabling a user,
 * changing a password or logging out takes effect immediately.
 *
 *   req.user  = { id, email, name, role, merchantId, status }
 *   req.actor = { type: 'user', id, email, role }
 *
 * Follow it with requireRole(...) (src/middleware/roleAccessCheck.js), which also sets
 * req.merchantId.
 *
 * Errors: 401 UNAUTHENTICATED (no / wrong kind of credential), 401 INVALID_TOKEN,
 * 401 TOKEN_EXPIRED, 403 USER_DISABLED, 403 MERCHANT_SUSPENDED.
 */
async function authenticate(req, res, next) {
	try {
		const token = extractBearerToken(req);
		if (!token) {
			throw ApiError.unauthorized(
				'Authentication is required (Authorization: Bearer <token>)',
				ErrorCodes.UNAUTHENTICATED
			);
		}
		if (token.startsWith('pf_sk_')) {
			throw ApiError.unauthorized('API keys are not accepted on this endpoint', ErrorCodes.UNAUTHENTICATED);
		}

		const claims = verifyAccessToken(token);
		const user = await User.findById(claims.sub).lean().exec();
		if (!user || (user.tokenVersion ?? 0) !== claims.tv) {
			throw ApiError.unauthorized('The session is no longer valid. Sign in again.', ErrorCodes.INVALID_TOKEN);
		}
		if (user.status !== UserStatus.ACTIVE) {
			throw ApiError.forbidden('The user account is disabled', ErrorCodes.USER_DISABLED);
		}
		if (!isStaffRole(user.role)) {
			const merchant = user.merchantId ? await Merchant.findById(user.merchantId).select('status').lean().exec() : null;
			if (!merchant) {
				throw ApiError.forbidden('The user is not linked to a merchant', ErrorCodes.FORBIDDEN);
			}
			if (merchant.status !== MerchantStatus.ACTIVE) {
				throw ApiError.forbidden('The merchant account is suspended', ErrorCodes.MERCHANT_SUSPENDED);
			}
		}

		req.merchantAccess = user.merchantAccess;
		req.user = {
			id: user._id,
			email: user.email,
			name: user.name,
			role: user.role,
			merchantId: user.merchantId ?? null,
			status: user.status,
		};
		req.actor = { type: ActorType.USER, id: user._id, email: user.email, role: user.role };
		return next();
	} catch (error) {
		if (ApiError.isApiError(error) && error.statusCode === 401) {
			AppLogger.warn(
				{
					step: StepStatus.JWT_AUTH_FAILED,
					reqId: req.requestId,
					apiEndPoint: `${req.method} ${req.originalUrl.split('?')[0]}`,
				},
				{ code: error.code, ip: req.ip }
			);
		}
		return next(error);
	}
}

module.exports = { authenticate, extractBearerToken };
