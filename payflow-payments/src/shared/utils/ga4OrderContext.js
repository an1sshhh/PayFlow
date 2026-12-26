/**
 * ga4OrderContext.js
 *
 * Builds the flat order context object that is serialised into the EJS template
 * and consumed by GA4.init() on the client side.
 *
 * Design intent: Every primitive field from the intent API request body (and the
 * resulting order document) must be present in this object so that merchants can
 * map any field as a GA4 parameter from the admin panel without requiring a code
 * change or redeployment.
 *
 * Fields intentionally excluded (server-side / security sensitive):
 *   - mask_email, mask_mobile   — internal PII masking artefacts
 *   - is_pii                    — internal encryption flag
 *   - acquirer_info             — full acquirer credential object
 *   - payment_method_details    — raw card / wallet details
 *   - billing_details           — raw nested billing object (billing_address,
 *                                 billing_city, billing_state, billing_zip are
 *                                 individually included as flat strings below)
 *   - failure_reason            — internal structured failure object
 *   - save_method               — internal recurring-card object
 *   - surcharge_details         — internal fee object
 *   - acq_fees_details          — internal fee object
 *   - discount_details          — internal discount object
 *   - fees_details              — internal fees object
 *   - whitelabel_name           — internal whitelabel object
 *   - file_paths / file_name / fileStatus — internal recon artefacts
 *   - __v                       — Mongoose version key
 *
 * All other fields, including any extra keys merchants send via .passthrough()
 * in the intent schema, are included as-is (strings and numbers only; objects
 * and arrays are skipped to keep the context flat).
 */

/**
 * Returns a safe string — empty string for null/undefined, String(value) otherwise.
 * @param {*} value
 * @returns {string}
 */
function safeStr(value) {
	if (value === null || value === undefined) return '';
	return String(value);
}

/**
 * Returns a safe number — 0 for null/undefined/NaN, Number(value) otherwise.
 * @param {*} value
 * @returns {number}
 */
function safeNum(value) {
	if (value === null || value === undefined) return 0;
	const n = Number(value);
	return isNaN(n) ? 0 : n;
}

/**
 * Server-side fields that must never be sent to the browser.
 * These are either internal processing artefacts, nested objects that are
 * not safe to serialise flat, or security-sensitive flags.
 */
const EXCLUDED_FIELDS = new Set([
	'mask_email',
	'mask_mobile',
	'is_pii',
	'acquirer_info',
	'payment_method_details',
	'billing_details',
	'failure_reason',
	'save_method',
	'surcharge_details',
	'acq_fees_details',
	'discount_details',
	'fees_details',
	'whitelabel_name',
	'file_paths',
	'file_name',
	'fileStatus',
	'__v',
]);

/**
 * Builds the GA4 order context object from an order document.
 *
 * Approach:
 * 1. Enumerate all own enumerable keys on the order object.
 * 2. Skip excluded fields and any values that are objects or arrays
 *    (keeps the context flat — GA4 params must be scalar).
 * 3. Apply well-known aliases / coercions for fields that need normalisation
 *    (e.g. currency fallback, payflow_txn_id alias).
 *
 * The resulting object is safe to JSON.stringify() directly into an EJS template.
 *
 * @param {object} order  — Mongoose document or plain object
 * @returns {object}      — Flat key/value map of all GA4-eligible order fields
 */
function buildGA4OrderContext(order) {
	if (!order || typeof order !== 'object') return {};

	// Mongoose documents expose a .toObject() method; use it to get a plain object
	const raw = typeof order.toObject === 'function' ? order.toObject() : order;

	const ctx = {};

	// Step 1: Copy all primitive own-keys that are not excluded
	for (const key of Object.keys(raw)) {
		if (EXCLUDED_FIELDS.has(key)) continue;
		const value = raw[key];
		// Skip objects (nested docs) and arrays — keep context flat
		if (value !== null && typeof value === 'object') continue;
		if (value === undefined) continue;
		ctx[key] = value;
	}

	// Step 2: Apply well-known aliases and coercions so GA4.init() always
	// receives the normalised keys it documents in _buildDefaultContext().
	// These intentionally overwrite any raw key of the same name so that
	// type coercion is guaranteed.

	ctx._id = safeStr(raw._id);
	ctx.trans_id = safeStr(raw.trans_id);
	ctx.curr_code = safeStr(raw.curr_code);
	// currency is the client-facing alias for curr_code
	ctx.currency = safeStr(raw.currency || raw.curr_code);
	ctx.amount = safeNum(raw.amount);
	ctx.merchant_order_token = safeStr(raw.merchant_order_token);
	ctx.customer_email = safeStr(raw.customer_email);
	ctx.customer_mobile = safeStr(raw.customer_mobile);
	ctx.customer_first_name = safeStr(raw.customer_first_name);
	ctx.customer_last_name = safeStr(raw.customer_last_name);
	ctx.email = safeStr(raw.email);
	ctx.phone = safeStr(raw.phone);
	ctx.success_url = safeStr(raw.success_url);
	ctx.fail_url = safeStr(raw.fail_url);
	ctx.pg_cancel_url = safeStr(raw.pg_cancel_url);
	ctx.api_key = safeStr(raw.api_key);
	ctx.desc = safeStr(raw.desc);
	ctx.ord_title = safeStr(raw.ord_title);
	ctx.ord_image = safeStr(raw.ord_image);
	ctx.usage = safeStr(raw.usage);
	ctx.payment_type = safeStr(raw.payment_type);
	ctx.status = safeStr(raw.status);
	ctx.acquirer_id = safeStr(raw.acquirer_id);
	ctx.acquirer_name = safeStr(raw.acquirer_name);
	ctx.acquirer_type = safeStr(raw.acquirer_type);
	ctx.billing_address = safeStr(raw.billing_address);
	ctx.billing_city = safeStr(raw.billing_city);
	ctx.billing_state = safeStr(raw.billing_state);
	ctx.billing_zip = safeStr(raw.billing_zip);
	ctx.country_code = safeStr(raw.country_code || 'AE');
	ctx.country = safeStr(raw.country);
	ctx.ipaddress = safeStr(raw.ipaddress);
	ctx.lat = safeStr(raw.lat);
	ctx.long = safeStr(raw.long);
	ctx.coupon_code = safeStr(raw.coupon_code);
	ctx.payment_method = safeStr(raw.payment_method);
	ctx.method = safeStr(raw.method);
	ctx.parent_token = safeStr(raw.parent_token);
	ctx.quick_payment_link = safeStr(raw.quick_payment_link);
	ctx.acquirer_transaction_id = safeStr(raw.acquirer_transaction_id);
	ctx.temp_order_id = safeStr(raw.temp_order_id);
	ctx.is_settled = safeStr(raw.is_settled);
	ctx.recurring = raw.recurring === true ? 'true' : 'false';
	ctx.recurring_date = safeStr(raw.recurring_date);
	ctx.charge_amount = safeNum(raw.charge_amount);
	ctx.settlement_amount = safeNum(raw.settlement_amount);
	ctx.net_amount = safeNum(raw.net_amount);
	ctx.base_currency = safeNum(raw.base_currency);
	ctx.platform_currency = safeNum(raw.platform_currency);
	ctx.prev_amount = safeNum(raw.prev_amount);
	ctx.refunded_amount = safeNum(raw.refunded_amount);
	ctx.velocity_score = safeNum(raw.velocity_score);
	ctx.status_check_count = safeNum(raw.status_check_count);

	// additional_info: flatten one level of scalar values so merchants can
	// reference e.g. additional_info.cust_id as a GA4 parameter key.
	// We do NOT expose nested objects within additional_info.
	if (raw.additional_info && typeof raw.additional_info === 'object') {
		for (const [k, v] of Object.entries(raw.additional_info)) {
			if (v !== null && typeof v === 'object') continue;
			if (v === undefined) continue;
			// Prefix with "additional_info_" to avoid key collisions
			ctx[`additional_info_${k}`] = v;
		}
	}

	return ctx;
}

module.exports = { buildGA4OrderContext };
