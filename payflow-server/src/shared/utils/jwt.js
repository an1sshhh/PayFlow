const jwt = require('jsonwebtoken');

const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

const TokenType = Object.freeze({ ACCESS: 'access', REFRESH: 'refresh' });
const ALGORITHM = 'HS256';

/**
 * Access token claims: { sub: userId, role, merchantId, tv: tokenVersion, type: 'access' }.
 * @param {{ _id?: string, id?: string, role: string, merchantId: string|null, tokenVersion: number }} user
 * @returns {string} signed JWT (HS256, issuer `payflow`)
 */
function signAccessToken(user) {
	return jwt.sign(
		{ role: user.role, merchantId: user.merchantId ?? null, tv: user.tokenVersion ?? 0, type: TokenType.ACCESS },
		config.jwt.accessSecret,
		{
			algorithm: ALGORITHM,
			issuer: config.jwt.issuer,
			subject: String(user._id ?? user.id),
			expiresIn: config.jwt.accessTtlSec,
		}
	);
}

/** Refresh token claims: { sub: userId, tv: tokenVersion, type: 'refresh' }. */
function signRefreshToken(user) {
	return jwt.sign({ tv: user.tokenVersion ?? 0, type: TokenType.REFRESH }, config.jwt.refreshSecret, {
		algorithm: ALGORITHM,
		issuer: config.jwt.issuer,
		subject: String(user._id ?? user.id),
		expiresIn: config.jwt.refreshTtlSec,
	});
}

/**
 * The `tokens` object returned by the auth endpoints.
 * @returns {{ tokenType: 'Bearer', accessToken: string, refreshToken: string, expiresIn: number, refreshExpiresIn: number }}
 */
function issueTokens(user) {
	return {
		tokenType: 'Bearer',
		accessToken: signAccessToken(user),
		refreshToken: signRefreshToken(user),
		expiresIn: config.jwt.accessTtlSec,
		refreshExpiresIn: config.jwt.refreshTtlSec,
	};
}

function verify(token, secret, expectedType) {
	let claims;
	try {
		claims = jwt.verify(token, secret, { algorithms: [ALGORITHM], issuer: config.jwt.issuer });
	} catch (error) {
		if (error?.name === 'TokenExpiredError') {
			throw ApiError.unauthorized('The token has expired', ErrorCodes.TOKEN_EXPIRED);
		}
		throw ApiError.unauthorized('The token is invalid', ErrorCodes.INVALID_TOKEN);
	}
	if (!claims || claims.type !== expectedType || typeof claims.sub !== 'string') {
		throw ApiError.unauthorized('The token is invalid', ErrorCodes.INVALID_TOKEN);
	}
	return claims;
}

/**
 * Verifies signature, issuer, expiry and type. Does NOT compare `tv` with User.tokenVersion -
 * the caller loads the user and does that.
 * @returns {{ sub: string, role: string, merchantId: string|null, tv: number, type: 'access', iat: number, exp: number }}
 * @throws {ApiError} 401 TOKEN_EXPIRED | INVALID_TOKEN
 */
function verifyAccessToken(token) {
	return verify(token, config.jwt.accessSecret, TokenType.ACCESS);
}

/**
 * @returns {{ sub: string, tv: number, type: 'refresh', iat: number, exp: number }}
 * @throws {ApiError} 401 TOKEN_EXPIRED | INVALID_TOKEN
 */
function verifyRefreshToken(token) {
	return verify(token, config.jwt.refreshSecret, TokenType.REFRESH);
}

module.exports = { TokenType, signAccessToken, signRefreshToken, issueTokens, verifyAccessToken, verifyRefreshToken };
