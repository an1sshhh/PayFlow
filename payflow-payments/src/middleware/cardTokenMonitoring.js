const ApiError = require('../core/ApiError.js');
const Merchant = require('../database/models/merchant.js');
const { processCardTokenPayment, validateBinService } = require('../modules/order/service.js');
const { logType } = require('../shared/loggers/types.js');
const { AUD, encryptCheckoutPayload } = require('../shared/utils/checkoutCrypto.js');
const { enrichLogWithOrder, extraLogger } = require('../shared/utils/logger.js');
const { StepStatus } = require('../types/stepStatus.js');

const BLOCKED_LOG_TYPE = 'CARD_TOKEN_MONITORING_BLOCKED';
const CHECK_FAILED_LOG_TYPE = 'CARD_TOKEN_MONITORING_CHECK_FAILED';

// Order in which the /payment/validate-bin checks are reported.
const VALIDATION_ORDER = ['cardScheme', 'binRange', 'cardRestriction', 'binStorage'];

/**
 * VP-3502 — apply the card rules of Velocity & Monitoring (Card Scheme, Manage
 * BIN Range, Block Card Number) to an intent that pays with a saved card.
 *
 * Runs only when the merchant has card_tokenization on and the intent carries
 * additional_info.card_token_details; every other intent passes straight
 * through. The saved card is resolved from the vault and checked by the
 * /payment/validate-bin service itself (validateBinService), given the same
 * encrypted payload the checkout page sends. A blocked card rejects
 * the intent with the rule's message; no order is created.
 *
 * User Country, Email, Mobile and Domain are already enforced for every intent
 * by validateMerchant. A token that cannot be resolved is left for
 * validate_token in createPaymentIntent to report. Unexpected errors fail open,
 * like the other monitoring validators.
 */
const validateCardTokenMonitoring = async (req, res, next) => {
	const tokenDetails = req.body?.additional_info?.card_token_details;
	const merchantRef = req.body?.merchant;
	if (!tokenDetails?.card_token || !tokenDetails?.payflow_id || !merchantRef?.id) {
		return next();
	}

	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { id: merchantRef.id, mid: merchantRef.mid, name: merchantRef.name },
	};

	try {
		const merchant = await Merchant.findById(merchantRef.id, { card_tokenization: 1 }).lean();
		if (!merchant?.card_tokenization) {
			return next();
		}

		const card = await processCardTokenPayment({
			card_token: tokenDetails.card_token,
			payflow_id: tokenDetails.payflow_id,
			cust_id: req.body.additional_info?.cust_id,
			merchant: { _id: merchantRef.id, mid: merchantRef.mid },
		});
		if (!card?.cardNumber) {
			return next();
		}

		// validateBinService takes the checkout page's encrypted payload, so the saved
		// card is wrapped the same way (in memory only) and checked unchanged. The order
		// token is required by validateIntent before this middleware runs; if it were ever
		// missing, wrapping throws and the existing fail-open path below applies.
		const payload = encryptCheckoutPayload(
			{
				card_number: card.cardNumber,
				merchant_id: merchantRef.id,
				merchant_order_token: req.body.merchant_order_token,
			},
			{ aud: AUD.PAYMENT_VALIDATE_BIN, tid: String(req.body.merchant_order_token ?? '') }
		);
		const result = await validateBinService({ payload }, req, req.requestId);
		if (!result?.success) {
			throw new Error(result?.message || 'Card validation failed');
		}
		if (result.data?.isValid !== false) {
			return next();
		}

		const validations = result.data.validations || {};
		const failed = VALIDATION_ORDER.find((name) => validations[name]?.valid === false);
		const message = validations[failed]?.message || result.message;

		// Card data is limited to the BIN (first 6 digits).
		const logData = {
			rule: failed,
			message,
			payflow_id: tokenDetails.payflow_id,
			cust_id: req.body.additional_info?.cust_id,
			bin: card.cardNumber.slice(0, 6),
		};
		await extraLogger(req.requestId, order, logData, BLOCKED_LOG_TYPE, logType.error);
		await enrichLogWithOrder(order, res, logData, undefined, StepStatus.BLOCK_REQUEST, logType.error);
		return next(ApiError.forbidden(message, { status: false, message }));
	} catch (error) {
		console.error('Error in validateCardTokenMonitoring:', error);
		await extraLogger(req.requestId, order, { error: error.message }, CHECK_FAILED_LOG_TYPE, logType.error);
		return next();
	}
};

module.exports = { validateCardTokenMonitoring };
