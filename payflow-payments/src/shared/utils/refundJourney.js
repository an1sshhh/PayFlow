'use strict';

const OrderJourney = require('../../database/models/orderJourney.js');

/**
 * Saves a refund-related OrderJourney entry. Never throws — failures are
 * logged to console.error so the refund flow is never interrupted by a
 * journey persistence problem.
 *
 * @param {string} orderId - The order _id
 * @param {string} title - Journey step title (shown in dashboard)
 * @param {object} [failureReason] - Optional failure_reason object
 * @returns {Promise<boolean>} true if saved, false if failed silently
 */
const saveRefundJourney = async (orderId, title, failureReason) => {
	if (!orderId || !title) return false;
	try {
		const entry = { orderid: orderId, title };
		if (failureReason) {
			entry.failure_reason = failureReason;
		}
		await new OrderJourney(entry).save();
		return true;
	} catch (err) {
		console.error('Failed to save refund journey:', err?.message);
		return false;
	}
};

/**
 * Logs the full refund lifecycle journey in one call.
 * Simplifies the repetitive try/catch blocks across all refund service versions.
 *
 * Steps logged (unless skipInit is true):
 *   1. Refund Initiated (with amount + currency in the title)
 *   2. Refund Request Sent to <acquirer>
 * Always logged:
 *   3. Refund Response Received from <acquirer> (with failure_reason if failed)
 *   4. Final status: Refund Completed | Partial Refund Completed | Refund Pending | Refund Failed
 *
 * @param {object} params
 * @param {string} params.orderId - The order _id
 * @param {string} params.acquirerName - Display name of the acquirer
 * @param {number} params.refundAmount - Requested refund amount (minor units)
 * @param {string} params.currency - Currency code (e.g. 'AED')
 * @param {number} [params.cancelPoints] - Points being cancelled (reward-points orders)
 * @param {object} params.acquirerResponse - The response from client.refund()
 * @param {string} params.finalStatus - One of: REFUNDED, PARTIAL_REFUNDED, REFUND_PENDING, PARTIAL_REFUND_PENDING, REFUND_FAILED, DECLINED, FAILED, ERROR
 * @param {boolean} [params.skipInit=false] - If true, skips steps 1 & 2 (useful when they were already logged before the acquirer call)
 */
const logRefundJourney = async ({
	orderId,
	acquirerName,
	refundAmount,
	currency,
	cancelPoints,
	acquirerResponse,
	finalStatus,
	skipInit = false,
}) => {
	const acqLabel = acquirerName || 'Acquirer';

	if (!skipInit) {
		// Build init title with amount so dashboard shows what was requested
		// refundAmount is in minor units (×100), divide for display
		const displayAmount = refundAmount / 100;
		let initTitle = `Refund Initiated — ${currency || ''} ${displayAmount}`.trim();
		if (cancelPoints && cancelPoints > 0) {
			initTitle += ` + ${cancelPoints} points`;
		}

		// 1. Refund Initiated
		await saveRefundJourney(orderId, initTitle);

		// 2. Request sent
		await saveRefundJourney(orderId, `Refund Request Sent to ${acqLabel}`);
	}

	// 3. Response received (no failure_reason here — it goes on the final status entry only)
	const responseFailed = !acquirerResponse?.success;
	await saveRefundJourney(orderId, `Refund Response Received from ${acqLabel}`);

	// 4. Final status
	const displayAmount = refundAmount / 100;
	if (responseFailed || ['REFUND_FAILED', 'DECLINED', 'FAILED', 'ERROR'].includes(finalStatus)) {
		await saveRefundJourney(orderId, 'Refund Failed', {
			source: 'ACQUIRER',
			code: acquirerResponse?.status_code || null,
			message: acquirerResponse?.message || 'Refund failed',
			step: 'REFUND',
		});
	} else if (['REFUND_PENDING', 'PARTIAL_REFUND_PENDING'].includes(finalStatus)) {
		let pendingTitle = `Refund Pending — ${currency || ''} ${displayAmount}`.trim();
		if (cancelPoints && cancelPoints > 0) {
			pendingTitle += ` + ${cancelPoints} points`;
		}
		await saveRefundJourney(orderId, pendingTitle);
	} else if (finalStatus === 'REFUNDED') {
		let completedTitle = `Refund Completed — ${currency || ''} ${displayAmount}`.trim();
		if (cancelPoints && cancelPoints > 0) {
			completedTitle += ` + ${cancelPoints} points`;
		}
		await saveRefundJourney(orderId, completedTitle);
	} else if (finalStatus === 'PARTIAL_REFUNDED') {
		let partialTitle = `Partial Refund Completed — ${currency || ''} ${displayAmount}`.trim();
		if (cancelPoints && cancelPoints > 0) {
			partialTitle += ` + ${cancelPoints} points`;
		}
		await saveRefundJourney(orderId, partialTitle);
	} else {
		// Fallback for CAPTURED or other mapped statuses treated as success
		await saveRefundJourney(orderId, `Refund Completed — ${currency || ''} ${displayAmount}`.trim());
	}
};

module.exports = {
	saveRefundJourney,
	logRefundJourney,
};
