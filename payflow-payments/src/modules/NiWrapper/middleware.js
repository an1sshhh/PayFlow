/**
 * @fileoverview NI Wrapper Middleware - JWT token validation for XLS Rewards API
 * @module NiWrapper/Middleware
 */

const jwt = require('jsonwebtoken');

const config = require('../../config.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');

/**
 * JWT Token Validation Middleware
 * Validates Bearer token for XLS Rewards API access
 */
const validateJwtToken = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const authHeader = req.headers.authorization;

		// Check if Authorization header exists
		if (!authHeader) {
			const mockOrder = {
				merchant: { mid: '', name: '' },
				_id: reqId,
			};

			await extraLogger(reqId, mockOrder, { reqId }, 'validateJwtToken: Missing Authorization header', 'ERROR');

			return res.status(HttpStatus.UNAUTHORIZED).json({
				error: 'invalid_request',
				error_description: 'The request is missing the required Authorization header.',
			});
		}

		// Check if it's a Bearer token
		const tokenMatch = authHeader.match(/^Bearer\s+([^\s]+)$/);
		if (!tokenMatch) {
			const mockOrder = {
				merchant: { mid: '', name: '' },
				_id: reqId,
			};

			await extraLogger(reqId, mockOrder, { reqId }, 'validateJwtToken: Invalid Authorization header format', 'ERROR');

			return res.status(HttpStatus.UNAUTHORIZED).json({
				error: 'invalid_request',
				error_description: 'The Authorization header must be in the format: Bearer <token>',
			});
		}

		const token = tokenMatch[1];
		const jwtSecret = config.jwtSecret || process.env.JWT_SECRET || 'your_jwt_secret_key';

		// Verify JWT token
		let decoded;
		try {
			decoded = jwt.verify(token, jwtSecret, {
				algorithms: ['HS256'],
				audience: 'xls_rewards_api',
				issuer: 'payflow_xls_rewards',
			});
		} catch (jwtError) {
			let errorType = 'invalid_token';
			let errorDescription = 'The access token provided is invalid.';

			if (jwtError.name === 'TokenExpiredError') {
				errorDescription = 'The access token has expired.';
			} else if (jwtError.name === 'JsonWebTokenError') {
				errorDescription = 'The access token is malformed.';
			}

			const mockOrder = {
				merchant: { mid: '', name: '' },
				_id: reqId,
			};

			await extraLogger(
				reqId,
				mockOrder,
				{
					reqId,
					error: jwtError.message,
				},
				'validateJwtToken: JWT verification failed',
				'ERROR'
			);

			return res.status(HttpStatus.UNAUTHORIZED).json({
				error: errorType,
				error_description: errorDescription,
			});
		}

		// Check token scope
		if (decoded.scope !== 'xls_rewards') {
			const mockOrder = {
				merchant: { mid: '', name: '' },
				_id: reqId,
			};

			await extraLogger(
				reqId,
				mockOrder,
				{
					reqId,
					scope: decoded.scope,
				},
				'validateJwtToken: Invalid token scope',
				'ERROR'
			);

			return res.status(HttpStatus.FORBIDDEN).json({
				error: 'insufficient_scope',
				error_description: 'The request requires higher privileges than provided by the access token.',
			});
		}

		// Attach merchant info to request
		req.merchant = {
			id: decoded.sub,
			client_id: decoded.client_id,
			name: decoded.merchant_name,
			mid: decoded.mid || decoded.client_id, // Use mid from token for merchant identification
		};

		const mockOrder = {
			merchant: { mid: decoded.client_id || '', name: decoded.merchant_name || '' },
			_id: reqId,
		};

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				merchant_id: decoded.sub,
				client_id: decoded.client_id,
			},
			'validateJwtToken: Token validation successful'
		);

		next();
	} catch (error) {
		const mockOrder = {
			merchant: { mid: '', name: '' },
			_id: req.requestId,
		};

		await extraLogger(
			req.requestId,
			mockOrder,
			{
				reqId: req.requestId,
				error: error.message,
			},
			'validateJwtToken: Token validation error',
			'ERROR'
		);

		return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
			error: 'server_error',
			error_description: 'The authorization server encountered an unexpected condition.',
		});
	}
};

module.exports = {
	validateJwtToken,
};
