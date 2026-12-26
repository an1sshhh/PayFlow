const mongoose = require('mongoose');
const { getCache, setCache, deleteCache } = require('../../cache/index.js');
const ApiError = require('../../core/ApiError.js');
const Merchant = require('../../database/models/merchant.js');
const Order = require('../../database/models/order.js');
const { createIntentSchema } = require('../schema/intent.js');
const { logType } = require('../shared/loggers/types.js');
const { formatZodErrors } = require('../shared/utils/index');
const { enrichLogWithOrder } = require('../shared/utils/logger.js');
const { StepStatus } = require('../types/stepStatus.js');
const { reconSchema } = require('../schema/reconTxn.js');

const MERCHANT_DETAILS_CACHE_TTL_SECONDS = 60 * 60 * 24; // 1 day

// Helper function to validate merchant services and minimum amount
const validateMerchantServicesAndAmount = async (req, merchantDetails, amount, order, res, next) => {
	const services = merchantDetails.services || {};
	const noOnlineServices =
		!services.creditcards?.selected &&
		!services.debitcards?.selected &&
		!services.upis?.selected &&
		!services.wallets?.selected &&
		!services.banks?.selected &&
		!merchantDetails.is_qr_code;

	const bankTransferOnly = merchantDetails.is_bank_transfer === true;
	const minAmount = merchantDetails.min_bank_transfer_amt;

	if (noOnlineServices && bankTransferOnly && minAmount && amount / 100 < minAmount) {
		let resp = {
			message: `Invalid Request, Amount should be more than ${minAmount} amount`
		};
		// log
		await enrichLogWithOrder(order, res, req.body, resp, StepStatus.INVALID_REQUEST, logType.error);
		return next(ApiError.notAcceptable(`Invalid Request, Amount should be more than ${minAmount} amount`));
	}

	return null; // No error, continue processing
};



const validateMerchant = async (req, res, next) => {
	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};
	try {
		const { mid, password } = req.headers;

		if (!mid || mid.trim() === '') {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MID_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Missing mid in request headers.', { status: false, message: 'Unauthorized request' })
			);
		}
		if (!password || password.trim() === '') {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.PASSWORD_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Missing password in request headers.', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}

		// Fetch merchant details directly from database
		const merchantDetails = await Merchant.findOne(
			{ mid, password, status: 'A' },
			{
				name: 1,
				is_qr_code: 1,
				services: 1,
				is_bank_transfer: 1,
				min_bank_transfer_amt: 1,
				whitelabel_id: 1,
				basecurrency: 1,
				status: 1,
				_id: 1,
				mid: 1,
			}
		).lean();

		if (!merchantDetails) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_NOT_FOUND, logType.error);
			return next(
				ApiError.unauthorized('Unauthorized request (invalid credentials or inactive merchant).', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}

		const { amount } = req.body;

		// Validate merchant services and minimum amount
		const validationError = await validateMerchantServicesAndAmount(req, merchantDetails, amount, order, res, next);
		if (validationError) return;

		req.body.merchant = {
			id:
				merchantDetails._id instanceof mongoose.Types.ObjectId
					? merchantDetails._id.toString()
					: String(merchantDetails._id),
			name: merchantDetails.name,
			mid: req.headers.mid,
			basecurrency: merchantDetails.basecurrency,
			whitelabel_id: merchantDetails.whitelabel_id,
		};

		return next();
	} catch (err) {
		//log
		//console.error('Error in validateMerchant:', err);
		await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
		return next(ApiError.internal(undefined, err));
	}
};

const simpleValidateMerchant = async (req, res, next) => {
	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};
	try {
		const { mid, password } = req.headers;
		if (!mid || !password) {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MID_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Unauthorized request', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}
		const checkmerchant = await Merchant.findOne(
			{ mid, password, status: 'A' },
			{
				name: 1,
				is_qr_code: 1,
				services: 1,
				is_bank_transfer: 1,
				min_bank_transfer_amt: 1,
				whitelabel_id: 1,
				basecurrency: 1,
				status: 1,
				_id: 1,
				mid: 1,
			}
		).lean();
		if (checkmerchant) {
			req.body = req.body || {};
			req.body.merchant = {
				id: checkmerchant._id,
				name: checkmerchant.name,
				mid: req.headers.mid,
				basecurrency: checkmerchant.basecurrency,
				whitelabel_id: checkmerchant.whitelabel_id,
			};
			return next();
		} else {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
			return next(
				ApiError.unauthorized('Unauthorized request', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}
	} catch (err) {
		//console.error('Error in simpleValidateMerchant:', err);
		return next(ApiError.internal('Internal server error', err));
	}
};

const validateMerchantWithCache = async (req, res, next) => {
	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};
	try {
		const { mid, password } = req.headers;

		if (!mid) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MID_REQUIRED, logType.error);
			return next(ApiError.badRequest('Missing mid in request headers.'));
		}
		if (!password) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.PASSWORD_REQUIRED, logType.error);
			return next(ApiError.badRequest('Missing password in request headers.'));
		}

		// Step 1: Authenticate and get the merchant's _id, ensure active status.
		const authenticatedMerchant = await Merchant.findOne({ mid, password, status: 'A' }, { _id: 1 }).lean();

		if (!authenticatedMerchant) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
			return next(ApiError.unauthorized('Unauthorized request (invalid credentials or inactive merchant).'));
		}
		const merchantId = authenticatedMerchant._id;

		// Step 2: Try to get other merchant details from cache.
		// Using 'mid' in cache key for potential ease of external invalidation if 'mid' is primary identifier.
		const merchantDetailsCacheKey = `merchant_details_${mid}`;
		let merchantDetails = getCache(merchantDetailsCacheKey);

		// Step 3: Validate cached details if found.
		if (merchantDetails) {
			// Cache Hit: Verify consistency.
			// Cached _id must match authenticated _id, and status should be 'A'.
			if (merchantDetails._id.toString() !== merchantId.toString() || merchantDetails.status !== 'A') {
				deleteCache(merchantDetailsCacheKey);
				merchantDetails = null;
			}
		}

		// Step 4: Fetch from DB if cache miss, stale, or inconsistent.
		if (!merchantDetails) {
			merchantDetails = await Merchant.findOne(
				{ _id: merchantId, status: 'A' },
				{
					name: 1,
					is_qr_code: 1,
					services: 1,
					is_bank_transfer: 1,
					min_bank_transfer_amt: 1,
					whitelabel_id: 1,
					basecurrency: 1,
					status: 1,
					_id: 1,
					mid: 1,
				}
			).lean();

			if (!merchantDetails) {

				await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
				return next(ApiError.internal('Merchant data inconsistency. Please try again.'));
			}
			// Store the fetched (non-sensitive) details in cache.
			setCache(merchantDetailsCacheKey, merchantDetails, MERCHANT_DETAILS_CACHE_TTL_SECONDS);
		}

		const { merchant_order_token, amount } = req.body;

		const existingOrder = await Order.findOne({
			'merchant.id': merchantDetails._id,
			merchant_order_token,
		});

		if (existingOrder) {
			// log
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.INTENT_DUPLICATE_ORDER, logType.error);
			return next(ApiError.conflict('Duplicate request'));
		}

		// Validate merchant services and minimum amount
		const validationError = await validateMerchantServicesAndAmount(req, merchantDetails, amount, order, res, next);
		if (validationError) return;

		req.body.merchant = {
			id: merchantDetails._id,
			name: merchantDetails.name,
			mid: req.headers.mid,
			basecurrency: merchantDetails.basecurrency,
			whitelabel_id: merchantDetails.whitelabel_id,
		};

		return next();
	} catch (err) {
		//log
		//console.error('Error in validateMerchant:', err);
		await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
		return next(ApiError.internal(undefined, err));
	}
};

const offerCheck = (req, res, next) => {
	if (req.headers.mid) {
		return simpleValidateMerchant(req, res, next);
	}
	next();
};

const validateProcessOrder = async (req, res, next) => {
	const { processOrderSchema } = require('../schema/processOrder.js');

	const parsed = processOrderSchema.safeParse(req.body ?? {});

	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		await enrichLogWithOrder(
			{ merchant_order_token: req.body.payment_token },
			res,
			req.body,
			errors,
			StepStatus.PAYMENT_CAPTURE_INVALID_BODY,
			logType.error
		);
		return next(ApiError.badRequest('Validation error', errors));
	}

	req.body = parsed.data;
	next();
};

const validateReconTxn = async (req, res, next) => {
	let result = reconSchema.safeParse(req.body ?? {});

	if (!result.success) {
		const errors = formatZodErrors(result.error);
		return next(ApiError.badRequest('Validation error', errors));
	}
	next();
}

module.exports = {
	validateIntent,
	validateMerchant,
	simpleValidateMerchant,
	validateMerchantWithCache,
	offerCheck,
	validateProcessOrder,
	validateReconTxn
};
