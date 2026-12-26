const { TXN_IP_AUDIT_TYPES } = require('../database/models/txnIpAudit.js');
const { recordTxnIpAudit } = require('../shared/utils/txnIpAudit.js');

const AUDIT_TYPES = new Set(Object.values(TXN_IP_AUDIT_TYPES));

// ENBD loyalty routes: trans_id / merchant_order_token are optional fields of the request body.
// They are stored when sent, and the row is written without them otherwise.
const BODY_IDENTIFIER_TYPES = new Set([
	TXN_IP_AUDIT_TYPES.BALANCE_INQUIRY,
	TXN_IP_AUDIT_TYPES.POINTS_REDEEM,
	TXN_IP_AUDIT_TYPES.CANCEL_REDEEM,
]);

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
 * Hands the audit identifiers a controller could only read after decoding the request
 * (balance-inquiry's encrypted payload). They replace the request body as the source.
 */
const setTxnIpAuditIdentifiers = (res, identifiers) => {
	if (res?.locals) res.locals.txnIpAuditIdentifiers = identifiers;
};

/**
 * Identifiers for the ENBD loyalty routes: only what the caller sent, never the shared log
 * context, where validateMerchant puts balance-inquiry's :txnId (a trans_id, a
 * merchant_order_token or an internal reqId) in both fields.
 */
const resolveBodyIdentifiers = (req, res) => {
	const source = res.locals?.txnIpAuditIdentifiers ?? req.body ?? {};
	return {
		trans_id: asIdentifier(source.trans_id),
		merchant_order_token: asIdentifier(source.merchant_order_token),
	};
};

/**
 * Schedules one transaction IP audit row for an authenticated merchant's request.
 * The row is written once the response is complete, so it carries the trans_id of
 * an order created later in the pipeline, and it never affects the response.
 * `comment` is the IP whitelisting outcome (TXN_IP_AUDIT_COMMENTS).
 */
const startTxnIpAudit = (req, res, type, mid, comment) => {
	if (!AUDIT_TYPES.has(type) || !mid) return;

	const fromBody = BODY_IDENTIFIER_TYPES.has(type);
	let recorded = false;
	const record = () => {
		if (recorded) return;
		recorded = true;
		const identifiers = fromBody ? resolveBodyIdentifiers(req, res) : resolveIdentifiers(req, res);
		void recordTxnIpAudit({
			req,
			type,
			comment,
			order: { ...identifiers, merchant: { mid } },
			requireIdentifier: !fromBody,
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

module.exports = { setTxnIpAuditIdentifiers, startTxnIpAudit };
