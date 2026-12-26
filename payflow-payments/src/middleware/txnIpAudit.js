const { TXN_IP_AUDIT_TYPES } = require('../database/models/txnIpAudit.js');
const { recordTxnIpAudit } = require('../shared/utils/txnIpAudit.js');

const AUDIT_TYPES = new Set(Object.values(TXN_IP_AUDIT_TYPES));

// Request bodies are not validated yet on intent routes, so only plain scalars count as identifiers.
// The value is kept as-is (no trimming) so it still matches the order it identifies.
const asIdentifier = (value) => {
	if (typeof value !== 'string' && typeof value !== 'number') return undefined;
	const text = String(value);
	return text.trim() === '' ? undefined : text;
};

/**
 * Picks the identifiers once the response is out. The order context that the
 * controller (or a rejecting middleware) passed to enrichLogWithOrder lives in
 * res.locals.__payflowLog.req, which is how a created intent gets its trans_id.
 * The request body is the fallback for requests that never reached an order.
 */
const resolveIdentifiers = (req, res) => {
	const logged = res.locals?.__payflowLog?.req || {};
	const transId = asIdentifier(logged.payflowTxnId) ?? asIdentifier(req.body?.transaction_id);
	let merchantOrderToken = asIdentifier(logged.merchantOrderToken) ?? asIdentifier(req.body?.merchant_order_token);
	// validateMerchant logs a refund with merchant_order_token = transaction_id when the body has no token.
	if (merchantOrderToken && merchantOrderToken === transId) merchantOrderToken = undefined;
	return { trans_id: transId, merchant_order_token: merchantOrderToken };
};

/**
 * Schedules one transaction IP audit row for an authenticated merchant's request.
 * The row is written once the response is complete, so it carries the trans_id of
 * an order created later in the pipeline, and it never affects the response.
 * `comment` is the IP whitelisting outcome (TXN_IP_AUDIT_COMMENTS).
 */
const startTxnIpAudit = (req, res, type, mid, comment) => {
	if (!AUDIT_TYPES.has(type) || !mid) return;

	let recorded = false;
	const record = () => {
		if (recorded) return;
		recorded = true;
		void recordTxnIpAudit({
			req,
			type,
			comment,
			order: { ...resolveIdentifiers(req, res), merchant: { mid } },
		});
	};

	// The client disconnected before the response. 'finish' will never fire, but the
	// pipeline keeps running (an intent may still be created), so record when it ends.
	const recordOnEnd = () => {
		const originalEnd = res.end;
		res.end = function (...args) {
			record();
			return originalEnd.apply(this, args);
		};
	};

	if (res.closed && !res.writableEnded) return recordOnEnd();

	res.once('finish', record);
	res.once('close', () => (res.writableEnded ? record() : recordOnEnd()));
};

module.exports = { startTxnIpAudit };
