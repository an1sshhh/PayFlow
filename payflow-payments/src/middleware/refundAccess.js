const crypto = require('crypto');

const ApiError = require('../core/ApiError.js');
const Merchant = require('../database/models/merchant.js');
const Order = require('../database/models/order.js');
const { logType } = require('../shared/loggers/types.js');
const { enrichLogWithOrder } = require('../shared/utils/logger.js');
const { StepStatus } = require('../types/stepStatus.js');

// Constant-time comparison; hashing first makes both sides the same length.
const hashesMatch = (received, stored) => {
	const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();
	return crypto.timingSafeEqual(digest(received), digest(stored));
};

/**
 * Merchant-panel override for a merchant whose allow_refund is false: the refund is let through
 * only when allow_merchant_refund is true AND the request carries a merchant_hash header that
 * matches the one stored for the merchant. Read from the DB here so merchant_hash never travels
 * on req.body.merchant (which is logged and copied onto orders).
 */
const isMerchantPanelRefundAllowed = async (merchantId, receivedHash) => {
	if (typeof receivedHash !== 'string' || receivedHash === '') return false;
	const doc = await Merchant.findById(merchantId, { allow_merchant_refund: 1, merchant_hash: 1 }).lean();
	if (!doc || doc.allow_merchant_refund !== true) return false;
	if (typeof doc.merchant_hash !== 'string' || doc.merchant_hash === '') return false;
	return hashesMatch(receivedHash, doc.merchant_hash);
};

/**
 * Middleware to check if refund is allowed based on merchant-level and acquirer-level flags.
 * Must run AFTER validateMerchant (uses req.body.merchant).
 * Falls back to DB fetch only if acquirers data is not already on req.body.merchant.
 */
const checkRefundAccess = async (req, res, next) => {
	try {
		const merchant = req.body.merchant;
		const transactionId = req.body.transaction_id;
		const amount = req.body.amount;
		if (!merchant?.id) {
			return next(
				ApiError.unauthorized('Merchant not authenticated', { status: false, message: 'Unauthorized request' })
			);
		}

		// Use data already fetched by validateMerchant; fallback to DB only if missing
		let { allow_refund, acquirers, payout_acquirers } = merchant;
		if (allow_refund === undefined && acquirers === undefined) {
			const doc = await Merchant.findById(merchant.id, { allow_refund: 1, acquirers: 1, payout_acquirers: 1 }).lean();
			if (!doc)
				return next(ApiError.unauthorized('Merchant not found', { status: false, message: 'Unauthorized request' }));
			allow_refund = doc.allow_refund;
			acquirers = doc.acquirers;
			payout_acquirers = doc.payout_acquirers;
		}

		// The merchant panel sends `merchant-hash`; `merchant_hash` is accepted too, but proxies such as
		// nginx drop header names containing underscores by default.
		const receivedHash = req.headers['merchant-hash'] ?? req.headers.merchant_hash;

		// Step 1: Merchant-level check (with the merchant-panel override)
		if (allow_refund === false && !(await isMerchantPanelRefundAllowed(merchant.id, receivedHash))) {
			const order = {
				_id: transactionId,
				trans_id: transactionId,
				merchant_order_token: transactionId,
				amount,
				merchant,
			};
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.REFUND_DISABLED_MERCHANT, logType.error);
			return next(
				ApiError.forbidden('Refund is disabled for this merchant. Please contact administration for further query.', {
					status: false,
					message: 'Refund is disabled for this merchant. Please contact administration for further query.',
				})
			);
		}

		// Step 2: Acquirer-level check
		if (transactionId) {
			const order = await Order.findOne(
				{ trans_id: transactionId, 'merchant.id': merchant.id },
				{ acquirer_id: 1 }
			).lean();

			if (order?.acquirer_id) {
				const allAcquirers = [...(acquirers || []), ...(Array.isArray(payout_acquirers) ? payout_acquirers : [])];
				const acq = allAcquirers.find((a) => a.name === order.acquirer_id);
				if (acq && acq.allow_refund === false) {
					const logOrder = {
						_id: transactionId,
						trans_id: transactionId,
						merchant_order_token: transactionId,
						amount,
						merchant,
					};
					await enrichLogWithOrder(
						logOrder,
						res,
						undefined,
						undefined,
						StepStatus.REFUND_DISABLED_ACQUIRER,
						logType.error
					);
					return next(
						ApiError.forbidden(
							'Refund is disabled for this acquirer. Please contact administration for further query.',
							{
								status: false,
								message: 'Refund is disabled for this acquirer. Please contact administration for further query.',
							}
						)
					);
				}
			}
		}

		next();
	} catch (err) {
		return next(ApiError.internal('Refund access check failed', err));
	}
};

module.exports = { checkRefundAccess };
