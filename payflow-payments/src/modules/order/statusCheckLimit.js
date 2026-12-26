/**
 * Status-check rate limit: the per-merchant skip.
 *
 * `skip_status_check_rate_limit` on the merchant lets one merchant's transactions go past STATUS_CHECK_LIMIT. It is
 * deliberately a strict `=== true` test: a missing field (every merchant that exists today) and any wrong-typed value
 * ('true', 1) keep the limit on, so the limit can only be switched off on purpose.
 */

'use strict';

/**
 * @param {{ count: number, limit: number, skipRateLimit: unknown }} input `count` is the transaction's status-check
 * count including the call being made.
 * @returns {{ blocked: boolean, skipped: boolean }} `blocked`: reject the call. `skipped`: the call is over the limit
 * and went through only because of the merchant's skip.
 */
const evaluateStatusCheckLimit = ({ count, limit, skipRateLimit }) => {
	const over = count > limit;
	return { blocked: over && skipRateLimit !== true, skipped: over && skipRateLimit === true };
};

/**
 * Marks the Kibana request line of a call that got past the limit only because of the skip. A logging fault must never
 * reach the request, so every failure here is swallowed.
 *
 * @param {object} res Express response; the request log lives on `res.locals.__payflowLog.req`.
 * @param {number} count The transaction's status-check count for this call.
 */
const recordLimitSkip = (res, count) => {
	try {
		const requestLog = res?.locals?.__payflowLog?.req;
		if (!requestLog) return;
		requestLog.extraData = {
			...requestLog.extraData,
			statusCheckRateLimitSkipped: true,
			statusCheckCount: count,
		};
	} catch {
		// Logging only: losing this line is acceptable, stopping the status check is not.
	}
};

module.exports = { evaluateStatusCheckLimit, recordLimitSkip };
