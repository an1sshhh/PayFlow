/**
 * ga4.js — Unified GA4 Tracking Module for PayFlow Host Pages
 *
 * Exposes window.GA4 namespace with configuration-driven event dispatching.
 * Reads merchant ga4Tags configuration at runtime, filters parameters per tag
 * based on isActive flags and event-based mapping, and dispatches events to
 * all active measurement IDs.
 *
 * INTEGRATION (3-step pattern):
 *
 * Step 1 — Include the GA4 partial in <head>:
 *   <%- include('partials/ga4_tracking', { ga4Tags: merchant.ga4Tags || [] }) %>
 *
 * Step 2 — Include this module before </body>:
 *   <script src="/js/ga4.js"></script>
 *
 * Step 3 — Initialize with Intent API body data:
 *   <script>
 *     GA4.init({
 *       order: <%- JSON.stringify(order) %>,
 *       merchant: <%- JSON.stringify({ _id: merchant._id, name: merchant.name, mid: merchant.mid, points_multiplier: merchant.points_multiplier }) %>,
 *       payment_page: 'seamless_enbd'
 *     }, window.__GA4_TAGS__);
 *   </script>
 */

(function () {
	'use strict';

	// -------------------------------------------------------------------------
	// Module-scoped state
	// -------------------------------------------------------------------------
	var _context = {};
	var _ga4Tags = [];
	var _pageLoadTimestamp = 0;
	var _pageViewFired = false;

	// -------------------------------------------------------------------------
	// Helper: safe string coercion
	// -------------------------------------------------------------------------
	function _safeString(value) {
		if (value === null || value === undefined) return '';
		return String(value);
	}

	// -------------------------------------------------------------------------
	// Helper: safe number coercion
	// -------------------------------------------------------------------------
	function _safeNumber(value) {
		if (value === null || value === undefined) return 0;
		var num = Number(value);
		return isNaN(num) ? 0 : num;
	}

	// -------------------------------------------------------------------------
	// _parseParameterKeys(paramStr)
	//   Parses the parameter value stored in ga4Tags config into an array of
	//   individual context key names.
	//
	//   Two formats are supported:
	//     1. Multi-key object format (NEW):
	//          "{ merchant_id, merchant_name, payflow_txn_id, amount }"
	//        → Extracts identifiers between { } separated by comma / newline.
	//
	//     2. Single-key string format (legacy backward compat):
	//          "payflow_txn_id"
	//        → Returns the string itself as a single-element array.
	//
	//   Returns an empty array for null/undefined/non-string input.
	// -------------------------------------------------------------------------
	function _parseParameterKeys(paramStr) {
		if (!paramStr || typeof paramStr !== 'string') return [];
		var trimmed = paramStr.trim();
		if (trimmed.length === 0) return [];

		// Multi-key format: { key1, key2, key3 }
		if (trimmed.charAt(0) === '{' && trimmed.charAt(trimmed.length - 1) === '}') {
			var inner = trimmed.slice(1, -1);
			var keys = [];
			var regex = /[a-zA-Z_][a-zA-Z0-9_]*/g;
			var match;
			while ((match = regex.exec(inner)) !== null) {
				// Deduplicate: only add if not already present
				if (keys.indexOf(match[0]) === -1) {
					keys.push(match[0]);
				}
			}
			return keys;
		}

		// Single-key format (legacy): "payflow_txn_id"
		return [trimmed];
	}

	// -------------------------------------------------------------------------
	// _filterParamsForTag(tag, eventName, mergedParams)
	//   Given a single GA4 tag object, an event name, and the merged params map,
	//   returns an object containing only those context keys where:
	//     - param.isActive === true
	//     - param.event === eventName (exact string match)
	//     - param.parameter resolves to at least one key that exists in mergedParams
	//
	//   param.parameter can be either:
	//     - Multi-key: "{ key1, key2, ... }" — all matching keys are added
	//     - Single-key: "key_name" (legacy) — the key is looked up directly
	// -------------------------------------------------------------------------
	function _filterParamsForTag(tag, eventName, mergedParams) {
		var result = {};
		if (!tag || !Array.isArray(tag.parameters)) {
			return result;
		}
		for (var i = 0; i < tag.parameters.length; i++) {
			var param = tag.parameters[i];
			if (!param || param.isActive !== true || param.event !== eventName || !param.parameter) {
				continue;
			}

			var keys = _parseParameterKeys(param.parameter);
			for (var j = 0; j < keys.length; j++) {
				var key = keys[j];
				if (
					Object.prototype.hasOwnProperty.call(mergedParams, key) &&
					mergedParams[key] !== undefined
				) {
					result[key] = mergedParams[key];
				}
			}
		}
		return result;
	}

	// -------------------------------------------------------------------------
	// STANDARDIZED_EVENTS
	//   Frozen allowlist of the six canonical event names recognised by this
	//   module. _dispatchEvent will silently exit for any name not in this set.
	//   Requirements: 1.1, 1.4, 10.1, 10.2
	// -------------------------------------------------------------------------
	var STANDARDIZED_EVENTS = Object.freeze({
		payment_page_view: true,
		payment_method_selected: true,
		payment_user_cancel: true,
		payment_session_expired: true,
		payment_slider_click: true,
		payment_checkout_click: true,
		payment_language_toggle: true,
		payment_input_enter: true,
	});

	// -------------------------------------------------------------------------
	// _dispatchEvent(eventName, eventParams)
	//   Core dispatch engine:
	//   1. Guards against unrecognised event names (not in STANDARDIZED_EVENTS)
	//   2. Merges _context base params with eventParams (eventParams take precedence)
	//   3. For each active tag in _ga4Tags (where isActive === true):
	//      a. Filters tag.parameters via _filterParamsForTag
	//      b. Calls gtag('event', eventName, filteredPayload) if gtag is available
	//         — each gtag() call is individually wrapped so a throwing tag does
	//           not abort processing of subsequent tags (Requirement 8.3)
	//   Wrapped in try/catch for silent failure — analytics must never break flows.
	// -------------------------------------------------------------------------
	function _dispatchEvent(eventName, eventParams) {
		try {
			// Guard: only dispatch recognised Standardized_Events (Requirement 1.1)
			if (!STANDARDIZED_EVENTS[eventName]) {
				return;
			}

			// Step 1: Merge context with event params (event params take precedence)
			var mergedParams = {};
			var key;
			for (key in _context) {
				if (Object.prototype.hasOwnProperty.call(_context, key)) {
					mergedParams[key] = _context[key];
				}
			}
			var params = eventParams && typeof eventParams === 'object' ? eventParams : {};
			for (key in params) {
				if (Object.prototype.hasOwnProperty.call(params, key)) {
					mergedParams[key] = params[key];
				}
			}

			// Step 2: Iterate active tags and dispatch
			for (var i = 0; i < _ga4Tags.length; i++) {
				var tag = _ga4Tags[i];
				if (!tag || tag.isActive !== true) {
					continue;
				}

				// Filter params for this tag and event
				var filteredPayload = _filterParamsForTag(tag, eventName, mergedParams);

				// Guard: only dispatch if the tag has at least one parameter configured
				// for this event. If filteredPayload is empty, the tag hasn't opted in.
				var hasKeys = false;
				for (var k in filteredPayload) {
					if (Object.prototype.hasOwnProperty.call(filteredPayload, k)) {
						hasKeys = true;
						break;
					}
				}
				if (!hasKeys) {
					continue;
				}

				// Per-tag exception isolation (Requirement 8.3): a throwing gtag() call
				// must not abort dispatch to the remaining tags in the list.
				try {
					// Guard: only call gtag if it's available as a function
					if (typeof gtag === 'function') {
						gtag('event', eventName, filteredPayload);
					}
				} catch (_tagErr) {
					// Silent per-tag failure — continue to next tag
				}
			}
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// _getTimeOnPage()
	//   Returns the number of whole seconds elapsed since page load (init).
	// -------------------------------------------------------------------------
	function _getTimeOnPage() {
		return Math.floor((Date.now() - _pageLoadTimestamp) / 1000);
	}

	// -------------------------------------------------------------------------
	// GA4.trackEvent(eventName, params)
	//   Public generic event dispatch. Calls _dispatchEvent internally.
	//   Allows host pages to fire custom or ad-hoc events.
	// -------------------------------------------------------------------------
	function trackEvent(eventName, params) {
		try {
			if (!eventName || typeof eventName !== 'string') {
				return;
			}
			var eventParams = params && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent(eventName, eventParams);
		} catch (_) {
			// Silent failure
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentPageView(params)
	//   Fires 'payment_page_view' exactly once per page session (one-shot guard).
	//   Subsequent calls within the same session return immediately without
	//   dispatching. The guard is reset each time GA4.init() is called.
	//   Requirements: 1.2, 2.1–2.5, 8.1–8.2
	// -------------------------------------------------------------------------
	function trackPaymentPageView(params) {
		try {
			// One-shot guard: only dispatch on the first call per page session
			if (_pageViewFired) {
				return;
			}
			_pageViewFired = true;
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_page_view', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentMethodSelected(params)
	//   Fires 'payment_method_selected' event. No one-shot guard.
	//   Expects params.payment_method string set by the caller.
	//   Requirements: 1.2, 3.1, 3.4–3.5, 8.1–8.2
	// -------------------------------------------------------------------------
	function trackPaymentMethodSelected(params) {
		try {
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_method_selected', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentUserCancel(params)
	//   Fires 'payment_user_cancel' event. No one-shot guard — dispatches on
	//   every call, allowing multiple voluntary-cancel events per session.
	//   Requirements: 1.2, 4.1, 4.3–4.5, 8.1–8.2
	// -------------------------------------------------------------------------
	function trackPaymentUserCancel(params) {
		try {
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_user_cancel', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentSessionExpired(params)
	//   Fires 'payment_session_expired' event. No one-shot guard.
	//   Requirements: 1.2, 5.1, 5.3–5.4, 8.1–8.2
	// -------------------------------------------------------------------------
	function trackPaymentSessionExpired(params) {
		try {
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_session_expired', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentSliderClick(params)
	//   Fires 'payment_slider_click' event. No one-shot guard.
	//   Expects params.points_value (post-snap numeric value) set by the caller.
	//   Requirements: 1.2, 6.1, 6.3–6.4, 8.1–8.2
	// -------------------------------------------------------------------------
	function trackPaymentSliderClick(params) {
		try {
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_slider_click', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentCheckoutClick(params)
	//   Fires 'payment_checkout_click' event. No one-shot guard.
	//   Caller supplies params.outcome ('initiated' | 'success' | 'failed' | 'error')
	//   and optionally params.http_status (integer). Both are passed through
	//   unchanged — no normalisation or validation is applied here.
	//   Requirements: 1.2, 7.1, 7.9–7.10, 8.1–8.2
	// -------------------------------------------------------------------------
	function trackPaymentCheckoutClick(params) {
		try {
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_checkout_click', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentLanguageToggle(params)
	//   Fires 'payment_language_toggle' when the user switches the page language.
	//   Expects params.selected_language (string, e.g. 'en', 'es').
	//   No one-shot guard — fires on every language change.
	// -------------------------------------------------------------------------
	function trackPaymentLanguageToggle(params) {
		try {
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_language_toggle', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// Event Handler: trackPaymentInputEnter(params)
	//   Fires 'payment_input_enter' event. No one-shot guard — fires per field
	//   each time the caller supplies new params (e.g. per-field PASS markers).
	//   Caller supplies params mapped to the admin-configured parameter keys:
	//   { card_number: 'PASS', exp_date: 'PASS', cardCode: 'PASS', card_holder_name: 'PASS' }
	// -------------------------------------------------------------------------
	function trackPaymentInputEnter(params) {
		try {
			var eventParams = params !== null && typeof params === 'object' ? params : {};
			eventParams.time_on_page = _getTimeOnPage();
			_dispatchEvent('payment_input_enter', eventParams);
		} catch (_) {
			// Silent failure — analytics must never break payment flows
		}
	}

	// -------------------------------------------------------------------------
	// GA4.init(intentApiBody, ga4Tags)
	//   Initializes the flat context map from Intent API body (order + merchant)
	//   and stores the ga4Tags configuration for event dispatch.
	//   Safe against null/undefined/malformed input — never throws.
	// -------------------------------------------------------------------------
	function init(intentApiBody, ga4Tags) {
		try {
			var body = intentApiBody && typeof intentApiBody === 'object' ? intentApiBody : {};
			var order = body.order && typeof body.order === 'object' ? body.order : {};
			var merchant = body.merchant && typeof body.merchant === 'object' ? body.merchant : {};

			_pageLoadTimestamp = Date.now();

			// Start with raw order and merchant fields so ANY key from the
			// Intent API body can be referenced as a parameter in ga4Tags config.
			// This enables dynamic/custom attributes added from the admin dashboard.
			_context = {};
			var key;
			for (key in order) {
				if (
					Object.prototype.hasOwnProperty.call(order, key) &&
					order[key] !== null &&
					order[key] !== undefined &&
					typeof order[key] !== 'object'
				) {
					_context[key] = order[key];
				}
			}
			for (key in merchant) {
				if (
					Object.prototype.hasOwnProperty.call(merchant, key) &&
					merchant[key] !== null &&
					merchant[key] !== undefined &&
					typeof merchant[key] !== 'object'
				) {
					_context[key] = merchant[key];
				}
			}

			// Apply well-known aliases on top (these override raw keys for consistency)
			_context.payflow_txn_id = _safeString(order.trans_id || order._id);
			_context.merchant_order_token = _safeString(order.merchant_order_token);
			_context.merchant_id = _safeString(merchant._id);
			_context.merchant_name = _safeString(merchant.name);
			_context.payment_page = _safeString(body.payment_page);
			_context.currency = _safeString(order.currency || order.curr_code);
			_context.amount = _safeNumber(order.amount);
			_context.email = _safeString(order.email);
			_context.phone = _safeString(order.phone);
			_context.customer_email = _safeString(order.customer_email);
			_context.customer_mobile = _safeString(order.customer_mobile);
			_context.customer_first_name = _safeString(order.customer_first_name);
			_context.customer_last_name = _safeString(order.customer_last_name);
			_context.billing_address = _safeString(order.billing_address);
			_context.billing_city = _safeString(order.billing_city);
			_context.country_code = _safeString(order.country_code);
			_context.mid = _safeString(merchant.mid);
			_context.points_multiplier = _safeNumber(merchant.points_multiplier);
			_context.page_load_timestamp = _pageLoadTimestamp;
			_context.trans_id = _safeString(order.trans_id);
			_context.api_key = _safeString(order.api_key);
			_context.pg_cancel_url = _safeString(order.pg_cancel_url);

			// Store ga4Tags config — default to empty array if invalid
			_ga4Tags = Array.isArray(ga4Tags) ? ga4Tags : [];

			// Reset checkout opened guard on re-init
			_pageViewFired = false;

			// Dispatch page_view through our engine so configured parameters
			// for the "page_view" event are sent. The built-in gtag('config')
			// page_view doesn't go through _dispatchEvent, so without this
			// explicit call, parameters mapped to "page_view" would never fire.
			_dispatchEvent('page_view', { time_on_page: 0 });
		} catch (_) {
			// Silent failure — analytics must never break payment flows
			_context = _buildDefaultContext();
			_ga4Tags = [];
			_pageLoadTimestamp = 0;
			_pageViewFired = false;
		}
	}

	// -------------------------------------------------------------------------
	// _buildDefaultContext()
	//   Returns a context map with all safe defaults.
	// -------------------------------------------------------------------------
	function _buildDefaultContext() {
		return {
			payflow_txn_id: '',
			merchant_order_token: '',
			merchant_id: '',
			merchant_name: '',
			payment_page: '',
			currency: '',
			amount: 0,
			email: '',
			phone: '',
			customer_email: '',
			customer_mobile: '',
			customer_first_name: '',
			customer_last_name: '',
			billing_address: '',
			billing_city: '',
			country_code: '',
			mid: '',
			points_multiplier: 0,
			page_load_timestamp: 0,
			trans_id: '',
			api_key: '',
			pg_cancel_url: '',
		};
	}

	// -------------------------------------------------------------------------
	// GA4.getContext()
	//   Returns a shallow copy of the full flat context map.
	// -------------------------------------------------------------------------
	function getContext() {
		try {
			var copy = {};
			for (var key in _context) {
				if (Object.prototype.hasOwnProperty.call(_context, key)) {
					copy[key] = _context[key];
				}
			}
			return copy;
		} catch (_) {
			return _buildDefaultContext();
		}
	}

	// -------------------------------------------------------------------------
	// GA4.getContextValue(key)
	//   Retrieves a single value from the context by key.
	//   Returns undefined if key does not exist.
	// -------------------------------------------------------------------------
	function getContextValue(key) {
		try {
			if (key && Object.prototype.hasOwnProperty.call(_context, key)) {
				return _context[key];
			}
			return undefined;
		} catch (_) {
			return undefined;
		}
	}

	// -------------------------------------------------------------------------
	// Expose the GA4 namespace on window
	// 11 properties — 4 core + 7 standardized handlers
	// -------------------------------------------------------------------------
	window.GA4 = {
		// Core
		init: init,
		getContext: getContext,
		getContextValue: getContextValue,
		trackEvent: trackEvent,

		// Standardized handlers
		trackPaymentPageView: trackPaymentPageView,
		trackPaymentMethodSelected: trackPaymentMethodSelected,
		trackPaymentUserCancel: trackPaymentUserCancel,
		trackPaymentSessionExpired: trackPaymentSessionExpired,
		trackPaymentSliderClick: trackPaymentSliderClick,
		trackPaymentCheckoutClick: trackPaymentCheckoutClick,
		trackPaymentLanguageToggle: trackPaymentLanguageToggle,
		trackPaymentInputEnter: trackPaymentInputEnter,
	};
})();
