/**
 * ga4_tracking.js — Generic GA4 Tracking Module for PayFlow Host Pages
 *
 * HOW TO INTEGRATE ON ANY HOST PAGE (4-step pattern):
 *
 * Step 1 — Include the GA4 partial in <head>:
 *   <%- include('partials/ga4_tracking', { ga4MeasurementId }) %>
 *
 * Step 2 — Render window.__PAYMENT_CONTEXT__ before this script:
 *   <script>
 *     window.__PAYMENT_CONTEXT__ = <%- JSON.stringify({ order: typeof order !== 'undefined' ? order : {}, merchant: typeof merchant !== 'undefined' ? merchant : {} }) %>;
 *   </script>
 *
 * Step 3 — Include this module before page-specific JS:
 *   <script src="/js/ga4_tracking.js"></script>
 *   <script src="/js/your_page_checkout.js"></script>
 *
 * Step 4 — Call initGA4Context as the FIRST statement in DOMContentLoaded:
 *   document.addEventListener('DOMContentLoaded', function () {
 *     initGA4Context({
 *       ...(window.__PAYMENT_CONTEXT__ || {}),
 *       payment_page: 'your_page_name', // e.g. 'seamless_enbd', 'hostpage_curacao'
 *     });
 *     // ... then trackEvent calls, etc.
 *   });
 *
 * Common_Dimensions automatically attached to every event:
 *   - payflow_txn_id       — internal PayFlow transaction ID
 *   - merchant_order_token — merchant's own reference number
 *   - merchant_id        — PayFlow merchant identifier (stable key for GA4 segmentation)
 *   - merchant_name      — merchant display name
 *   - payment_page       — which Host Page fired this event (for per-merchant page reporting)
 */

// ---------------------------------------------------------------------------
// Event Taxonomy — frozen constant; use GA4_EVENTS.<KEY> everywhere, never raw strings
// ---------------------------------------------------------------------------
const GA4_EVENTS = Object.freeze({
	CHECKOUT_OPENED: 'checkout_opened',
	PAYMENT_METHOD_SELECTED: 'payment_method_selected',
	FORM_FIELD_FOCUSED: 'form_field_focused',
	FORM_FIELD_ERROR: 'form_field_error',
	CHECK_POINTS_CLICKED: 'check_points_clicked',
	CHECK_POINTS_SUCCESS: 'check_points_success',
	CHECK_POINTS_FAILED: 'check_points_failed',
	PAY_BUTTON_CLICKED: 'pay_button_clicked',
	PAYMENT_SUBMITTED: 'payment_submitted',
	PAYMENT_API_ERROR: 'payment_api_error',
	SESSION_EXPIRED: 'session_expired',
	BACK_BUTTON_CLICKED: 'back_button_clicked',
	TRANSACTION_CANCELLED: 'transaction_cancelled',
});

// ---------------------------------------------------------------------------
// Session_Context — module-level variables (zero-values before initGA4Context)
// ---------------------------------------------------------------------------
let _payflow_txn_id = '';
let _merchant_order_token = '';
let _merchant_id = '';
let _merchant_name = '';
let _payment_page = '';
let _currency = '';
let _amount = 0;
let _pageLoadTimestamp = 0; // set by initGA4Context; used for time_to_pay / time_on_page

// ---------------------------------------------------------------------------
// initGA4Context(contextData)
//   Populates Session_Context from window.__PAYMENT_CONTEXT__ + payment_page literal.
//   A second call fully replaces the first (last-write-wins).
// ---------------------------------------------------------------------------
function initGA4Context(contextData) {
	const ctx = contextData && typeof contextData === 'object' ? contextData : {};
	const order = ctx.order || {};
	const merchant = ctx.merchant || {};

	_payflow_txn_id = (order.trans_id || order._id || '').toString();
	_merchant_order_token = (order.merchant_order_token || '').toString();
	_merchant_id = merchant._id ? String(merchant._id) : '';
	_merchant_name = (merchant.name || '').toString();
	_payment_page = (ctx.payment_page || '').toString();
	_currency = (order.currency || '').toString();

	const parsedAmount = parseFloat(order.amount);
	_amount = isNaN(parsedAmount) ? 0 : parsedAmount;

	_pageLoadTimestamp = Date.now();
}

// ---------------------------------------------------------------------------
// getGA4Context()
//   Returns a copy of the current Session_Context (excluding pageLoadTimestamp).
//   Before initGA4Context is called, all fields are at zero-values.
// ---------------------------------------------------------------------------
function getGA4Context() {
	return {
		payflow_txn_id: _payflow_txn_id,
		merchant_order_token: _merchant_order_token,
		merchant_id: _merchant_id,
		merchant_name: _merchant_name,
		payment_page: _payment_page,
		currency: _currency,
		amount: _amount,
	};
}

// ---------------------------------------------------------------------------
// trackEvent(eventName, params)
//   Merges Session_Context into params (caller-supplied keys take precedence).
//   All 5 Common_Dimensions are always present as string keys in every event.
//   Silent no-op if gtag is not loaded — never throws, never logs.
// ---------------------------------------------------------------------------
function trackEvent(eventName, params) {
	try {
		const mergedParams = Object.assign({}, getGA4Context(), params || {});
		if (typeof gtag === 'function') {
			gtag('event', eventName, mergedParams);
		}
	} catch (_) {
		// Silent — never throw, never log
	}
}

// ---------------------------------------------------------------------------
// getTimeOnPage()  — internal helper for time_on_page_seconds / time_to_pay_seconds
// ---------------------------------------------------------------------------
function getTimeOnPage() {
	if (!_pageLoadTimestamp) return 0;
	return Math.max(0, Math.floor((Date.now() - _pageLoadTimestamp) / 1000));
}

// ---------------------------------------------------------------------------
// 4.1 — checkout_opened (one-shot: fires exactly once per page load)
// ---------------------------------------------------------------------------
let _checkoutOpenedFired = false;

function trackCheckoutOpened(currency, value) {
	if (_checkoutOpenedFired) return;
	_checkoutOpenedFired = true;
	trackEvent(GA4_EVENTS.CHECKOUT_OPENED, {
		currency: currency || _currency || '',
		value: typeof value === 'number' && !isNaN(value) ? value : _amount || 0,
	});
}

// ---------------------------------------------------------------------------
// 4.2 — payment_method_selected (wrapped in try-catch so tab UI still works)
// ---------------------------------------------------------------------------
const KNOWN_PAYMENT_METHODS = ['points-only', 'card-only', 'card-points', 'easy-payment'];

function trackPaymentMethodSelected(tabElement) {
	try {
		const rawTab = tabElement ? tabElement.getAttribute('data-tab') : null;
		const paymentMethod = rawTab && KNOWN_PAYMENT_METHODS.includes(rawTab) ? rawTab : 'unknown';
		const isDisabled = tabElement ? Boolean(tabElement.disabled) : false;
		trackEvent(GA4_EVENTS.PAYMENT_METHOD_SELECTED, {
			payment_method: paymentMethod,
			is_disabled: isDisabled,
		});
	} catch (_) {
		// Silent — tab-switching UI must continue uninterrupted
	}
}

// ---------------------------------------------------------------------------
// 4.3 — Form interaction events (form_field_focused, form_field_error)
// ---------------------------------------------------------------------------
function trackFormFieldFocused(fieldName) {
	trackEvent(GA4_EVENTS.FORM_FIELD_FOCUSED, { field_name: fieldName || '' });
}

function trackFormFieldError(fieldName, errorMessage) {
	const message = typeof errorMessage === 'string' ? errorMessage.slice(0, 100) : '';
	trackEvent(GA4_EVENTS.FORM_FIELD_ERROR, {
		field_name: fieldName || '',
		error_message: message,
	});
}

// ---------------------------------------------------------------------------
// 4.4 — Check-points events
// ---------------------------------------------------------------------------
function trackCheckPointsClicked(cardNumberRaw) {
	// Extract last 4 rightmost numeric characters
	const digits = (cardNumberRaw || '').replace(/\D/g, '');
	const card_last4 = digits.length >= 4 ? digits.slice(-4) : '';
	trackEvent(GA4_EVENTS.CHECK_POINTS_CLICKED, { card_last4 });
}

function trackCheckPointsSuccess(pointsBalance) {
	const balance =
		typeof pointsBalance === 'number' && !isNaN(pointsBalance) && pointsBalance >= 0 ? Math.floor(pointsBalance) : 0;
	trackEvent(GA4_EVENTS.CHECK_POINTS_SUCCESS, { points_balance: balance });
}

function trackCheckPointsFailed(httpStatusOrError) {
	let error_code;
	if (httpStatusOrError === null || httpStatusOrError === undefined) {
		error_code = 'network_error';
	} else if (typeof httpStatusOrError === 'number') {
		error_code = String(httpStatusOrError);
	} else {
		error_code = String(httpStatusOrError) || 'network_error';
	}
	trackEvent(GA4_EVENTS.CHECK_POINTS_FAILED, { error_code });
}

// ---------------------------------------------------------------------------
// 4.5 — pay_button_clicked (includes time_to_pay_seconds)
// ---------------------------------------------------------------------------
function trackPayButtonClicked(options) {
	const opts = options || {};
	const pointsInput = document.getElementById('points-used');
	const rawPoints = pointsInput ? parseFloat(pointsInput.value) : NaN;
	const points_used = !isNaN(rawPoints) ? rawPoints : 0;

	const activeTab = document.querySelector('.tab-button.active');
	const payment_method = activeTab ? activeTab.getAttribute('data-tab') || '' : '';

	const time_to_pay_seconds = getTimeOnPage();

	trackEvent(GA4_EVENTS.PAY_BUTTON_CLICKED, {
		currency: opts.currency || _currency || '',
		value: opts.value || _amount || 0,
		points_used,
		payment_method,
		time_to_pay_seconds,
	});
}

// ---------------------------------------------------------------------------
// 4.6 — payment_submitted (must be called BEFORE window.location.href redirect)
// ---------------------------------------------------------------------------
function trackPaymentSubmitted(options) {
	const opts = options || {};
	trackEvent(GA4_EVENTS.PAYMENT_SUBMITTED, {
		currency: opts.currency || _currency || '',
		value: typeof opts.value === 'number' && !isNaN(opts.value) ? opts.value : _amount || 0,
		points_used: typeof opts.points_used === 'number' && !isNaN(opts.points_used) ? opts.points_used : 0,
	});
}

// ---------------------------------------------------------------------------
// 4.7 — payment_api_error
// ---------------------------------------------------------------------------
function trackPaymentApiError(options) {
	const opts = options || {};
	const http_status = typeof opts.http_status === 'number' && !isNaN(opts.http_status) ? opts.http_status : 0;
	trackEvent(GA4_EVENTS.PAYMENT_API_ERROR, {
		currency: opts.currency || _currency || '',
		value: typeof opts.value === 'number' && !isNaN(opts.value) ? opts.value : _amount || 0,
		http_status,
	});
}

// ---------------------------------------------------------------------------
// 4.8 — Session / navigation events
// ---------------------------------------------------------------------------
function trackSessionExpired() {
	trackEvent(GA4_EVENTS.SESSION_EXPIRED, {
		time_on_page_seconds: getTimeOnPage(),
	});
}

function trackBackButtonClicked() {
	trackEvent(GA4_EVENTS.BACK_BUTTON_CLICKED, {
		time_on_page_seconds: getTimeOnPage(),
	});
}

function trackTransactionCancelled() {
	try {
		trackEvent(GA4_EVENTS.TRANSACTION_CANCELLED, {
			reason: 'user_initiated',
			time_on_page_seconds: getTimeOnPage(),
		});
	} catch (_) {
		// Silently swallow — cancellation flow must continue uninterrupted
	}
}
