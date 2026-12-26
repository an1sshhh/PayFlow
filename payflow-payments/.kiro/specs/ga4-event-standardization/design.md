# Design Document — GA4 Event Standardization

## Overview

This refactor replaces the fragmented, 20+ handler GA4 API surface on `public/js/ga4.js` with a lean 6-handler taxonomy while preserving the entire internal dispatch engine. The goal is a single, stable set of event names that both payment pages (`curacao.js` and `checkout_enbd.js`) call at precisely defined trigger points.

**Files modified:**

- `public/js/ga4.js` — public API surface replaced; internals untouched
- `public/js/curacao.js` — call-site updates at 3 trigger points
- `public/js/checkout_enbd.js` — call-site updates at 6 trigger points

**Files not modified:**

- `views/hostpage_curacao.ejs`
- `views/seamless_enbd.ejs`
- `views/partials/ga4_tracking.ejs`
- `src/database/models/merchant.js`

---

## Architecture

The module retains its existing IIFE structure and internal-state pattern. Only the public namespace shape changes.

```mermaid
graph TD
    subgraph ga4.js ["ga4.js (IIFE)"]
        direction TB
        STATE["Module State\n_context, _ga4Tags\n_pageLoadTimestamp\n_pageViewFired"]
        HELPERS["Helpers\n_safeString, _safeNumber\n_buildDefaultContext"]
        FILTER["_filterParamsForTag(tag, eventName, mergedParams)"]
        DISPATCH["_dispatchEvent(eventName, eventParams)"]
        GETTOP["_getTimeOnPage()"]
        INIT["init()"]
        GET_CTX["getContext() / getContextValue()"]
        TRACK_EVT["trackEvent()"]
        H1["trackPaymentPageView()"]
        H2["trackPaymentMethodSelected()"]
        H3["trackPaymentUserCancel()"]
        H4["trackPaymentSessionExpired()"]
        H5["trackPaymentSliderClick()"]
        H6["trackPaymentCheckoutClick()"]
        NAMESPACE["window.GA4\n10 public properties"]

        STATE --> DISPATCH
        HELPERS --> DISPATCH
        FILTER --> DISPATCH
        GETTOP --> H1 & H2 & H3 & H4 & H5 & H6 & TRACK_EVT
        DISPATCH --> H1 & H2 & H3 & H4 & H5 & H6 & TRACK_EVT
        H1 & H2 & H3 & H4 & H5 & H6 & TRACK_EVT & INIT & GET_CTX --> NAMESPACE
    end

    CURACAO["curacao.js"] -- "trackPaymentPageView\ntrackPaymentMethodSelected\ntrackPaymentCheckoutClick" --> NAMESPACE
    ENBD["checkout_enbd.js"] -- "trackPaymentPageView\ntrackPaymentMethodSelected\ntrackPaymentUserCancel\ntrackPaymentSessionExpired\ntrackPaymentSliderClick\ntrackPaymentCheckoutClick" --> NAMESPACE
    NAMESPACE --> GTAG["gtag() (Google Tag Manager)"]
```

### Key architectural decisions

1. **One-shot guard renamed and repurposed.** The existing `_checkoutOpenedFired` flag is renamed to `_pageViewFired` and wired to `trackPaymentPageView`. The old `trackCheckoutOpened` is removed. `GA4.init()` resets this flag exactly as before.

2. **Strict event allowlist inside `_dispatchEvent`.** A frozen set of the six canonical event names is checked before any tag iteration. Unrecognised event names produce no dispatch. This replaces the prior implicit passthrough behaviour.

3. **outcome param is caller-supplied.** `trackPaymentCheckoutClick` accepts a `params` object from the caller; no internal logic maps outcomes. Valid outcome values are `'initiated'`, `'success'`, `'failed'`, and `'error'`. The module does not validate the value — invalid values simply produce a dispatch with whatever outcome string was supplied (analytics, not gating).

4. **`_dispatchEvent` per-tag exception isolation.** Each tag's `gtag()` call is already inside the outer `try/catch`. The design calls for the inner loop to be wrapped so that a throwing tag does not abort processing of subsequent tags.

---

## Components and Interfaces

### `public/js/ga4.js` — Revised Module

#### Module-scoped state (unchanged except rename)

| Variable             | Type      | Purpose                                                                         |
| -------------------- | --------- | ------------------------------------------------------------------------------- |
| `_context`           | `{}`      | Flat key-value context map populated by `init()`                                |
| `_ga4Tags`           | `[]`      | Tag configuration array from `init()`                                           |
| `_pageLoadTimestamp` | `number`  | `Date.now()` captured at `init()` time                                          |
| `_pageViewFired`     | `boolean` | One-shot guard for `trackPaymentPageView` (renamed from `_checkoutOpenedFired`) |

#### Internal constants

```javascript
var STANDARDIZED_EVENTS = {
	payment_page_view: true,
	payment_method_selected: true,
	payment_user_cancel: true,
	payment_session_expired: true,
	payment_slider_click: true,
	payment_checkout_click: true,
};
```

#### Preserved internals (no changes)

- `_safeString(value)` — unchanged
- `_safeNumber(value)` — unchanged
- `_filterParamsForTag(tag, eventName, mergedParams)` — unchanged
- `_dispatchEvent(eventName, eventParams)` — **one structural change**: unknown `eventName` (not in `STANDARDIZED_EVENTS`) exits immediately before tag iteration; per-tag `gtag()` calls are individually wrapped in their own `try/catch` within the existing outer `try/catch`
- `_getTimeOnPage()` — unchanged
- `_buildDefaultContext()` — unchanged
- `init(intentApiBody, ga4Tags)` — unchanged except `_checkoutOpenedFired` → `_pageViewFired`
- `getContext()` — unchanged
- `getContextValue(key)` — unchanged
- `trackEvent(eventName, params)` — unchanged

#### New handler signatures (replace all old handlers)

```javascript
// One-shot guard: fires payment_page_view only once per init
function trackPaymentPageView(params) { ... }

// Fires payment_method_selected; expects params.payment_method string
function trackPaymentMethodSelected(params) { ... }

// Fires payment_user_cancel; no one-shot guard
function trackPaymentUserCancel(params) { ... }

// Fires payment_session_expired
function trackPaymentSessionExpired(params) { ... }

// Fires payment_slider_click; expects params.points_value number
function trackPaymentSliderClick(params) { ... }

// Fires payment_checkout_click; expects params.outcome string
function trackPaymentCheckoutClick(params) { ... }
```

Every new handler follows the same pattern:

1. Wrap entire body in `try/catch` (silent failure).
2. Normalise `params` to `{}` if not a plain object.
3. Set `eventParams.time_on_page = _getTimeOnPage()`.
4. Call `_dispatchEvent(eventName, eventParams)`.

`trackPaymentPageView` additionally checks and sets `_pageViewFired` before dispatching.

#### `window.GA4` public namespace — exactly 10 properties

```javascript
window.GA4 = {
	// Core (unchanged)
	init: init,
	getContext: getContext,
	getContextValue: getContextValue,
	trackEvent: trackEvent,

	// Standardized handlers (new)
	trackPaymentPageView: trackPaymentPageView,
	trackPaymentMethodSelected: trackPaymentMethodSelected,
	trackPaymentUserCancel: trackPaymentUserCancel,
	trackPaymentSessionExpired: trackPaymentSessionExpired,
	trackPaymentSliderClick: trackPaymentSliderClick,
	trackPaymentCheckoutClick: trackPaymentCheckoutClick,
};
```

All previously exported handlers (`trackCheckoutOpened`, `trackBeginCheckout`, `trackPayButtonClicked`, `trackCheckPointsClicked`, `trackTransactionCancelled`, `trackBackButtonClicked`, `trackSelectPaymentMethod`, `trackFormFieldFocused`, `trackFormFieldError`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackSessionExpired`, `trackCheckPointsSuccess`, `trackCheckPointsFailed`, `trackPaymentCancelled`, `trackPaymentTimeout`) are **removed** from the namespace.

---

### `public/js/curacao.js` — Call-site Changes

Three trigger-point changes. All other code is untouched.

#### 1. `window.onload` — add `trackPaymentPageView`

```javascript
// BEFORE (no GA4 page view call)
window.onload = function () {
	initializePanels();
	// ...
};

// AFTER
window.onload = function () {
	GA4.trackPaymentPageView(); // ← added as first statement
	initializePanels();
	// ...
};
```

#### 2. `swichPanel` — replace `trackSelectPaymentMethod` with `trackPaymentMethodSelected`

```javascript
// BEFORE
if (isUserClick) {
  const panelToMethod = { pnlcards: 'cards', pnlupiwallet: 'upi_wallet', ... };
  GA4.trackSelectPaymentMethod(panelToMethod[type] || 'unknown');
}

// AFTER
if (isUserClick) {
  const panelToMethod = {
    pnlcards: 'cards',
    pnlupiwallet: 'upi_wallet',
    pnlbank: 'netbanking',
    pnlqrcode: 'qrcode',
    pnlbank_transfer: 'bank_transfer',
  };
  GA4.trackPaymentMethodSelected({ payment_method: panelToMethod[type] || 'unknown' });
}
```

#### 3. `sendPaymentDataToAnet` — replace `trackCheckoutOpened` + `trackBeginCheckout` with `trackPaymentCheckoutClick({ outcome: 'initiated' })`

```javascript
// BEFORE
GA4.trackCheckoutOpened();
GA4.trackBeginCheckout();

// AFTER
GA4.trackPaymentCheckoutClick({ outcome: 'initiated' });
```

#### 4. `paymentFormUpdate` success path — replace `trackPaymentSuccess` with `trackPaymentCheckoutClick({ outcome: 'success' })`

```javascript
// BEFORE
GA4.trackPaymentSuccess(getCurrentPaymentMethodCuracao());

// AFTER
GA4.trackPaymentCheckoutClick({ outcome: 'success' });
```

#### 5. `paymentFormUpdate` error path — replace `trackPaymentFailed` with `trackPaymentCheckoutClick({ outcome: 'failed', http_status })`

```javascript
// BEFORE
GA4.trackPaymentFailed(httpStatus, errorReason, getCurrentPaymentMethodCuracao());

// AFTER
GA4.trackPaymentCheckoutClick({ outcome: 'failed', http_status: httpStatus });
```

---

### `public/js/checkout_enbd.js` — Call-site Changes

Six trigger-point changes. All other code (slider math, session timer, card validation, etc.) is untouched.

#### 1. `DOMContentLoaded` — add `trackPaymentPageView` as first GA4 call

```javascript
document.addEventListener('DOMContentLoaded', function () {
	GA4.trackPaymentPageView(); // ← added as very first statement in handler
	// ... existing code ...
});
```

#### 2. `initializeTabSwitching` button click handler — replace dual calls with single `trackPaymentMethodSelected`

```javascript
// BEFORE
GA4.trackPaymentMethodSelected(this);
GA4.trackSelectPaymentMethod(this);

// AFTER
const knownTabs = ['points-only', 'card-only', 'card-points', 'easy-payment'];
const tabName = this.getAttribute('data-tab');
GA4.trackPaymentMethodSelected({
	payment_method: knownTabs.includes(tabName) ? tabName : 'unknown',
});
```

#### 3. `handleSessionExpiry` (inside `initializeSessionTimer`) — replace dual session calls

```javascript
// BEFORE
GA4.trackSessionExpired();
GA4.trackPaymentSessionExpired();

// AFTER
GA4.trackPaymentSessionExpired();
```

#### 4. `initializeBackButton` yes-btn handler — replace dual cancel calls

```javascript
// BEFORE
GA4.trackTransactionCancelled();
GA4.trackPaymentCancelled();

// AFTER
GA4.trackPaymentUserCancel();
```

#### 5. `initializeSlider` — add `trackPaymentSliderClick` inside `handleSliderInput`

```javascript
function handleSliderInput(e) {
	// ... existing snap/round logic produces roundedValue ...
	updatePointsUI(roundedValue);
	GA4.trackPaymentSliderClick({ points_value: roundedValue }); // ← added after updatePointsUI
}
```

#### 6. `initializePaymentButton` — replace all legacy checkout/success/error calls

```javascript
// Pay button click — BEFORE:
GA4.trackBeginCheckout();
GA4.trackCheckoutOpened();
GA4.trackPayButtonClicked({ value: ... });
// AFTER (single call, first thing before any async work):
GA4.trackPaymentCheckoutClick({ outcome: 'initiated' });

// Success path — BEFORE:
GA4.trackEvent('payment_submitted', { ... });
GA4.trackPaymentSuccess(getCurrentPaymentMethod());
// AFTER:
GA4.trackPaymentCheckoutClick({ outcome: 'success' });

// API error path — BEFORE:
GA4.trackPaymentApiError({ ..., http_status: response.status });
GA4.trackPaymentFailed(response.status, 'api_error', getCurrentPaymentMethod());
// AFTER:
GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: response.status });

// Network error path — BEFORE:
GA4.trackPaymentFailed(0, 'network_error', getCurrentPaymentMethod());
// AFTER:
GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: 0 });
```

The same four substitutions apply to both the standard NGENIUS payment path (around line 5008) and the EPP (Easy Payment Plan) payment path (around line 3472) inside `initializePaymentButton`.

---

## Data Models

### GA4 Context (populated by `GA4.init()`, unchanged)

| Key                               | Type   | Source                                | Default |
| --------------------------------- | ------ | ------------------------------------- | ------- |
| `payflow_txn_id`                    | string | `order.trans_id \|\| order._id`       | `''`    |
| `merchant_order_token`            | string | `order.merchant_order_token`          | `''`    |
| `merchant_id`                     | string | `merchant._id`                        | `''`    |
| `merchant_name`                   | string | `merchant.name`                       | `''`    |
| `payment_page`                    | string | `body.payment_page`                   | `''`    |
| `currency`                        | string | `order.currency \|\| order.curr_code` | `''`    |
| `amount`                          | number | `order.amount`                        | `0`     |
| `email`                           | string | `order.email`                         | `''`    |
| `phone`                           | string | `order.phone`                         | `''`    |
| _(+ additional fields as before)_ |        |                                       |         |

### Event Payloads (merged context + handler params)

Each handler sets `time_on_page` before dispatch. The `_filterParamsForTag` function then selects only the keys mapped in `ga4Tags[].parameters[]` for the given event.

| Event name                | Handler-supplied extra keys                           |
| ------------------------- | ----------------------------------------------------- |
| `payment_page_view`       | _(none beyond time_on_page)_                          |
| `payment_method_selected` | `payment_method` (string)                             |
| `payment_user_cancel`     | _(none beyond time_on_page)_                          |
| `payment_session_expired` | _(none beyond time_on_page)_                          |
| `payment_slider_click`    | `points_value` (number)                               |
| `payment_checkout_click`  | `outcome` (string), optionally `http_status` (number) |

### `ga4Tags[].parameters[].event` field values

After the refactor, the only valid values for `parameter.event` in the merchant database are:

```
payment_page_view
payment_method_selected
payment_user_cancel
payment_session_expired
payment_slider_click
payment_checkout_click
```

Any existing database entries mapping old event names (`checkout_opened`, `begin_checkout`, etc.) will silently produce no dispatch because `_dispatchEvent` will not find a matching active tag parameter — this is the graceful migration path.

### `outcome` enum for `payment_checkout_click`

| Value         | Trigger                                         |
| ------------- | ----------------------------------------------- |
| `'initiated'` | User clicks pay/submit button (before API call) |
| `'success'`   | Payment API returns 2xx                         |
| `'failed'`    | Curacao page: non-2xx or network failure        |
| `'error'`     | ENBD page: non-2xx or network failure           |

---

## Correctness Properties

_A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees._

### Property 1: One-shot guard on payment_page_view

_For any_ number N ≥ 1 of consecutive calls to `GA4.trackPaymentPageView()` within a single page session (without an intervening `GA4.init()` call), the `payment_page_view` event SHALL be dispatched via `_dispatchEvent` exactly once — on the first call — and all subsequent calls SHALL produce no dispatch.

**Validates: Requirements 2.2**

---

### Property 2: Init resets the one-shot guard (round-trip)

_For any_ sequence of the form: `GA4.init(A)` → `GA4.trackPaymentPageView()` → `GA4.init(B)` → `GA4.trackPaymentPageView()`, the event SHALL be dispatched twice in total (once after each `init`), regardless of what data objects A and B contain.

**Validates: Requirements 2.3**

---

### Property 3: payment_user_cancel has no one-shot guard

_For any_ integer N ≥ 1 calls to `GA4.trackPaymentUserCancel()` within a single page session, the `payment_user_cancel` event SHALL be dispatched exactly N times.

**Validates: Requirements 4.5**

---

### Property 4: Silent-fail contract — no exception escapes any handler

_For any_ handler in `{trackPaymentPageView, trackPaymentMethodSelected, trackPaymentUserCancel, trackPaymentSessionExpired, trackPaymentSliderClick, trackPaymentCheckoutClick, trackEvent, init, getContext, getContextValue}`, if any internal function call or sub-expression throws a synchronous exception, then calling the handler SHALL return normally (no thrown exception reaches the caller) and no `console` method SHALL be called.

**Validates: Requirements 8.1, 8.2**

---

### Property 5: Parameter filtering correctness

_For any_ tag object and any merged parameter map, `_filterParamsForTag(tag, eventName, mergedParams)` SHALL include a parameter `p` in its result if and only if all three of the following hold: `p.isActive === true`, `p.event === eventName` (exact case-sensitive string equality), and `p.parameter` is a key in `mergedParams` with a defined (non-`undefined`) value. Any parameter that fails even one of these conditions SHALL be excluded from the result.

**Validates: Requirements 10.1, 10.2**

---

### Property 6: outcome values for payment_checkout_click are one of four strings

_For any_ call to `GA4.trackPaymentCheckoutClick({ outcome: v })`, the `outcome` value forwarded to `_dispatchEvent` SHALL equal exactly the string `v` passed by the caller, without coercion, normalisation, or modification; the module SHALL NOT block or silently rewrite `v`.

> Note: The module is a passthrough for `outcome`; validity enforcement is a caller-side concern. This property verifies the pass-through contract — that outcome is faithfully conveyed — which is what can be formally tested. Combined with the call-site tests, this ensures only valid values (`'initiated'`, `'success'`, `'failed'`, `'error'`) reach `_dispatchEvent` in production.

**Validates: Requirements 7.1, 7.9**

---

### Property 7: time_on_page is always a non-negative integer

_For any_ call to any of the six standardized handlers or `trackEvent`, at any point in time after `GA4.init()` has been called, the `time_on_page` value included in the dispatch payload SHALL be a non-negative integer (i.e., `Number.isInteger(time_on_page) && time_on_page >= 0`).

**Validates: Requirements 2.4, 3.4, 4.3, 5.3, 6.3, 7.9**

---

### Property 8: \_dispatchEvent continues after a per-tag gtag() throw

_For any_ array of N active tags (N ≥ 2) where exactly one tag's `gtag()` call throws a synchronous exception during a dispatch, the remaining N-1 tags SHALL still have their filtered payloads submitted to `gtag()`; the overall dispatch SHALL complete without propagating the exception to the caller.

**Validates: Requirements 8.3**

---

### Property 9: Event params take precedence over context in merged payload

_For any_ key K that exists in both the GA4_Context (set by `GA4.init()`) and in the `params` object passed to a handler, the value from `params` SHALL appear in the `mergedParams` map used by `_filterParamsForTag`, overwriting the context value for that key.

**Validates: Requirements 9.2**

---

### Property 10: Re-init fully replaces context

_For any_ two distinct `intentApiBody` objects A and B, calling `GA4.init(A)` followed by `GA4.init(B)` SHALL result in `GA4.getContext()` reflecting only the data from B; no key-value pair exclusive to A SHALL remain accessible via `GA4.getContextValue()`.

**Validates: Requirements 9.4**

---

## Error Handling

All error handling in this module follows the **silent-fail** principle established in the existing codebase: analytics must never break, delay, or throw in the payment flow.

| Scenario                                                        | Handling                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Unknown `eventName` passed to `_dispatchEvent`                  | Early return, no tag iteration, no dispatch                                                 |
| `params` is `null`, `undefined`, or non-object                  | Normalised to `{}` before `time_on_page` is appended                                        |
| `gtag` not defined on global scope                              | `typeof gtag === 'function'` guard prevents `ReferenceError`                                |
| `gtag()` throws during one tag's dispatch                       | Per-tag `try/catch` catches the error; iteration continues to next tag                      |
| `GA4.init()` called with malformed input                        | Outer `try/catch` resets state to safe defaults (`_buildDefaultContext()`, `_ga4Tags = []`) |
| Any handler body throws unexpectedly                            | Outer `try/catch` in each handler returns `undefined`; no `console` output                  |
| `_filterParamsForTag` receives null tag or missing `parameters` | Early return with empty `{}` result                                                         |

---

## Testing Strategy

### Unit tests (example-based)

These cover specific scenarios and edge cases not captured by properties:

- `window.GA4` exposes exactly 10 properties and none of the removed handlers
- Each of the 6 handler functions is of type `function`
- `trackPaymentPageView()` dispatches `'payment_page_view'` event name
- `trackPaymentMethodSelected({ payment_method: 'cards' })` dispatches `'payment_method_selected'` with correct event name
- `trackPaymentCheckoutClick({ outcome: 'success' })` dispatches with `outcome` key preserved
- `GA4.init()` with `null` does not throw and sets context to defaults
- `typeof gtag === 'function'` guard: when `gtag` is undefined, no `ReferenceError` is thrown
- Curacao `swichPanel` panel-to-method map correctness: each panel ID maps to the correct string
- Curacao `swichPanel` with `isUserClick = false`: `trackPaymentMethodSelected` is NOT called
- ENBD `initializeTabSwitching`: unrecognised `data-tab` maps to `'unknown'`
- ENBD `initializeBackButton` yes-btn: `trackPaymentUserCancel` called before cancel API
- ENBD `initializeBackButton` no-btn: `trackPaymentUserCancel` NOT called

### Property-based tests (fast-check / similar)

Each property test runs a minimum of **100 iterations** with randomly generated inputs.

Tests are tagged with: `// Feature: ga4-event-standardization, Property N: <property_text>`

| Property                       | What is generated                                        | What is asserted                                             |
| ------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------ |
| P1 (one-shot guard)            | Random N in [1..20], random init data                    | `dispatchCount === 1` across all N calls                     |
| P2 (guard reset on re-init)    | Two random init bodies A and B                           | Total dispatch count === 2                                   |
| P3 (no guard on cancel)        | Random N in [1..20]                                      | `dispatchCount === N`                                        |
| P4 (silent-fail)               | Random stub that throws inside each handler              | No exception propagates; `console.error/warn/log` not called |
| P5 (parameter filtering)       | Random tag parameter configs, random mergedParams        | Inclusion/exclusion matches the 3-condition rule             |
| P6 (outcome passthrough)       | Random outcome strings (valid and invalid)               | `_dispatchEvent` receives exact unmodified `outcome` value   |
| P7 (time_on_page)              | Random delays between init and handler call              | `time_on_page >= 0` and `Number.isInteger(time_on_page)`     |
| P8 (per-tag throw continuity)  | Random N-tag arrays, random throwing tag index           | All N-1 non-throwing tags still call gtag                    |
| P9 (params precedence)         | Random context keys and overlapping params keys          | `mergedParams[sharedKey] === params[sharedKey]`              |
| P10 (re-init replaces context) | Two random init bodies A and B with disjoint unique keys | Keys exclusive to A are absent after init(B)                 |

**Library:** [fast-check](https://github.com/dubzzz/fast-check) — the recommended property-based testing library for JavaScript. It integrates with Jest and Vitest and has no external runtime dependencies.

**Test configuration:**

```javascript
fc.assert(
	fc.property(...generators, (...args) => {
		/* assertion */
	}),
	{
		numRuns: 100, // minimum 100 iterations per property
		verbose: true, // show counterexample on failure
	}
);
```

### Integration / smoke tests

- `window.GA4` namespace shape after script load (10-key check)
- `GA4.init()` with a realistic intentApiBody populates all required context keys
- `GA4.init()` with empty ga4Tags array: subsequent handler calls return normally without error

### What is NOT tested here

- `views/` EJS templates (no changes)
- `views/partials/ga4_tracking.ejs` (no changes)
- `src/database/models/merchant.js` (no changes)
- Actual Google Analytics data collection (end-to-end GA4 dashboard verification is outside unit test scope)
