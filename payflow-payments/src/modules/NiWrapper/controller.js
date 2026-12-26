/**
 * @fileoverview NI Wrapper Controller - Handles XLS Rewards API requests
 * @module NiWrapper/Controller
 */

const {
	balanceInquiryService,
	pointsRedeemService,
	cancelRedemptionService,
	generateTokenService,
	// generateExternalTokenService,
} = require('./service');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { setTxnIpAuditIdentifiers } = require('../../middleware/txnIpAudit.js');
const { logType } = require('../../shared/loggers/types.js');
const { AUD, decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');
const { extraLogger, enrichLogWithOrder } = require('../../shared/utils/logger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');

/**
 * The part of a balance-inquiry payload that is the request itself.
 *
 * The checkout page sends the whole order next to the balance request so the service can read the
 * order's ids and amount from it; those land in the log's own fields (token, txn id, amount,
 * currency). The order is not part of what is asked of the balance API, so repeating it in the
 * request body would add a few KB of order and customer data to the line for nothing.
 * @param {*} payload - The decrypted request payload.
 * @returns {*} The payload without its `order`.
 */
const requestForLog = (payload) => {
	if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload;
	return Object.fromEntries(Object.entries(payload).filter(([key]) => key !== 'order'));
};

/**
 * OAuth 2.0 Token Generation Controller
 * Handles token generation requests for XLS Rewards API access
 */
const generateToken = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const { mid, password } = req.body;

		await extraLogger(reqId, { merchant: { mid } }, { reqBody: req.body }, 'ENBD_Generate_token_Req');

		const result = await generateTokenService({
			mid,
			password,
			reqId,
		});

		if (!result.success) {
			await extraLogger(
				reqId,
				{ merchant: { mid } },
				{ reqBody: req.body },
				'ENBD_Generate_token_ErrResponse',
				'ERROR'
			);

			return res.status(result.statusCode).json({
				error: result.error,
				error_description: result.error_description,
			});
		}

		await extraLogger(reqId, { merchant: { mid } }, { reqBody: req.body }, 'ENBD_Generate_token_Res');

		// Return OAuth 2.0 compliant response
		return res.status(result.statusCode).json({
			access_token: result.access_token,
			token_type: result.token_type,
			expires_in: result.expires_in,
			scope: result.scope,
		});
	} catch (error) {
		next(error);
	}
};

/**
 * Balance Inquiry API Controller
 * Handles balance inquiry requests to XLS Rewards API
 * NOW USING mid/password validation instead of JWT token
 */
const balanceInquiry = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		// NO LONGER USING: const merchantInfo = req.merchant; // From JWT token validation

		// Handle both encrypted payload and direct body
		let decryptedData;
		if (req.body.payload) {
			decryptedData = decryptCheckoutPayload(req.body.payload, {
				aud: AUD.ENBD_BALANCE_INQUIRY,
				tid: req.params.txnId,
				requestId: reqId,
			});
		} else {
			decryptedData = req.body;
		}

		// Optional audit ids, readable only after decryption: top-level first, then the checkout page's order.
		setTxnIpAuditIdentifiers(res, {
			trans_id: decryptedData?.trans_id ?? decryptedData?.order?.trans_id,
			merchant_order_token: decryptedData?.merchant_order_token ?? decryptedData?.order?.merchant_order_token,
		});

		// await extraLogger(
		// 	reqId,
		// 	{ merchant: { mid: req.headers.mid } },
		// 	{ reqBody: decryptedData },
		// 	'ENBD_Balance_Inquiry_Req'
		// );

		const result = await balanceInquiryService({
			data: decryptedData,
			reqId,
			// merchantInfo: null, // Not using JWT token anymore
			merchantInfo: { mid: req.headers.mid, password: req.headers.password },
			reqHeaders: req.headers,
		});

		const { order, ...otherData } = result;

		if (!result?.success) {
			await enrichLogWithOrder(order, res, requestForLog(decryptedData), otherData, result.stepStatus, logType.error);

			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Balance inquiry failed', result);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized access', result);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal(result.message || 'External token generation failed', result);
			} else {
				throw ApiError.internal(result.message || 'Balance inquiry failed', result);
			}
		}

		await enrichLogWithOrder(order, res, requestForLog(decryptedData), otherData, result.stepStatus);

		ApiResponse.success(res, result.data, 'Balance inquiry successful', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

/**
 * Points Redeem API Controller
 * Handles points redemption requests to XLS Rewards API
 * NOW USING mid/password validation instead of JWT token
 */
const pointsRedeem = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		// NO LONGER USING: const merchantInfo = req.merchant; // From JWT token validation

		await extraLogger(reqId, { merchant: { mid: req.headers.mid } }, { reqBody: req.body }, 'ENBD_Point_Redeem_Req');

		const result = await pointsRedeemService({
			data: req.body,
			reqId,
			merchantInfo: { mid: req.headers.mid, password: req.headers.password }, // Fixed: using headers like balanceInquiry
			reqHeaders: req.headers,
		});

		if (!result?.success) {
			await extraLogger(
				reqId,
				{ merchant: { mid: req.headers.mid } },
				{ result },
				'ENBD_Point_Redeem_ErrResponse',
				'ERROR'
			);

			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Points redeem failed', result);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized access', result);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal(result.message || 'External token generation failed', result);
			} else {
				throw ApiError.internal(result.message || 'Points redeem failed', result);
			}
		}

		await extraLogger(reqId, { merchant: { mid: req.headers.mid } }, { result }, 'ENBD_Point_Redeem_res');

		ApiResponse.success(res, result.data, 'Points redeem successful', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

/**
 * Cancel Redemption API Controller
 * Handles redemption cancellation requests to XLS Rewards API
 * NOW USING mid/password validation instead of JWT token
 */
const cancelRedemption = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		// NO LONGER USING: const merchantInfo = req.merchant; // From JWT token validation

		await extraLogger(reqId, { merchant: { mid: req.headers.mid } }, { reqBody: req.body }, 'ENBD_Cancel_Redeem_Req');

		const result = await cancelRedemptionService({
			data: req.body,
			reqId,
			merchantInfo: { mid: req.headers.mid, password: req.headers.password }, // Fixed: using headers like balanceInquiry
			reqHeaders: req.headers,
		});

		if (!result?.success) {
			await extraLogger(
				reqId,
				{ merchant: { mid: req.headers.mid } },
				{ result },
				'ENBD_Cancel_Redeem_ErrResponse',
				'ERROR'
			);

			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Cancel redemption failed', result);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized access', result);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal(result.message || 'External token generation failed', result);
			} else {
				throw ApiError.internal(result.message || 'Cancel redemption failed', result);
			}
		}

		await extraLogger(reqId, { merchant: { mid: req.headers.mid } }, { result }, 'ENBD_Cancel_Redeem_res');

		ApiResponse.success(res, result.data, 'Cancel redemption successful', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

/**
 * External Token Generation Controller
 * Handles token generation requests from NI API Gateway
 */

module.exports = {
	generateToken,
	// generateExternalToken,
	balanceInquiry,
	pointsRedeem,
	cancelRedemption,
};
