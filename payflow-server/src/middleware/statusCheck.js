const ApiError = require('../core/ApiError.js');
const { getMerchantSettings } = require('../database/dbo/merchantDBO.js');
const { ErrorCodes } = require('../types/errorCodes.js');

/**
 * Merchant API reads of payments and refunds (docs/CONTRACT.md 13.15) are refused with
 * 403 STATUS_CHECK_NOT_ALLOWED when the merchant's settings have
 * `permissions.allowStatusCheck: false`. Mounted after `validateMerchant` (needs req.merchantId),
 * on the GET routes of `/api/v1` only: the panel (`/core`) and the POSTs are never affected.
 */
async function requireStatusCheckAllowed(req, res, next) {
	try {
		const settings = await getMerchantSettings(req.merchantId);
		if (settings.permissions.allowStatusCheck === false) {
			throw ApiError.forbidden(
				'The status check API is turned off for this merchant',
				ErrorCodes.STATUS_CHECK_NOT_ALLOWED
			);
		}
		return next();
	} catch (error) {
		return next(error);
	}
}

module.exports = { requireStatusCheckAllowed };
