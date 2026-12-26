# Implementation Plan: GA4 Event Standardization

## Overview

Replace the fragmented 20+ handler GA4 public API with a lean 6-handler taxonomy, then update the two payment page call sites. The internal `_dispatchEvent` engine, helpers, and `GA4.init()` are kept intact; only the public namespace shape and the per-page call sites change. Implementation proceeds core-module first so page files have a stable API to call.

## Tasks

- [x] 1. Refactor `public/js/ga4.js` — replace public API surface
  - [x] 1.1 Add `STANDARDIZED_EVENTS` allowlist and harden `_dispatchEvent`
    - Add the frozen `STANDARDIZED_EVENTS` object (`payment_page_view`, `payment_method_selected`, `payment_user_cancel`, `payment_session_expired`, `payment_slider_click`, `payment_checkout_click`) immediately before `_dispatchEvent`.
    - Inside `_dispatchEvent`, add an early-return guard: if `eventName` is not a key in `STANDARDIZED_EVENTS`, return immediately without iterating tags.
    - Wrap each `gtag('event', …)` call inside the tag-iteration loop in its own inner `try/catch` so a throwing tag does not abort remaining tags (Requirement 8.3, Design § "per-tag exception isolation").
    - Keep all existing merge and filter logic unchanged.
    - _Requirements: 1.1, 1.4, 8.3, 10.1, 10.2_

  - [x] 1.2 Rename `_checkoutOpenedFired` → `_pageViewFired` and wire to `init`
    - Rename the module-scoped flag `_checkoutOpenedFired` to `_pageViewFired` in its declaration, inside `init()` (reset line), and inside the catch block of `init()`.
    - This is the only state change needed to support the `trackPaymentPageView` one-shot guard.
    - _Requirements: 2.2, 2.3_

  - [x] 1.3 Implement the six new standardized handler functions
    - Replace all old handler functions (`trackCheckoutOpened`, `trackBeginCheckout`, `trackPayButtonClicked`, `trackCheckPointsClicked`, `trackTransactionCancelled`, `trackBackButtonClicked`, `trackSelectPaymentMethod`, `trackFormFieldFocused`, `trackFormFieldError`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackSessionExpired`, `trackCheckPointsSuccess`, `trackCheckPointsFailed`, `trackPaymentCancelled`, `trackPaymentTimeout`, `trackPaymentSessionExpired`) with these six new ones:
      - `trackPaymentPageView(params)` — one-shot guard using `_pageViewFired`; dispatches `'payment_page_view'`.
      - `trackPaymentMethodSelected(params)` — no guard; dispatches `'payment_method_selected'`.
      - `trackPaymentUserCancel(params)` — no guard; dispatches `'payment_user_cancel'`.
      - `trackPaymentSessionExpired(params)` — no guard; dispatches `'payment_session_expired'`.
      - `trackPaymentSliderClick(params)` — no guard; dispatches `'payment_slider_click'`.
      - `trackPaymentCheckoutClick(params)` — no guard; dispatches `'payment_checkout_click'` with caller-supplied `outcome` and optional `http_status` passed through unchanged.
    - Each handler: wraps body in `try/catch` (silent fail, no `console` output); normalises `params` to `{}` if not a plain object; sets `eventParams.time_on_page = _getTimeOnPage()`; calls `_dispatchEvent`.
    - _Requirements: 1.2, 2.1–2.5, 3.1, 3.4–3.5, 4.1, 4.3–4.5, 5.1, 5.3–5.4, 6.1, 6.3–6.4, 7.1, 7.9–7.10, 8.1–8.2_

  - [x] 1.4 Replace `window.GA4` namespace with exactly 10 properties
    - Rewrite the `window.GA4 = { … }` block to expose only: `init`, `getContext`, `getContextValue`, `trackEvent`, `trackPaymentPageView`, `trackPaymentMethodSelected`, `trackPaymentUserCancel`, `trackPaymentSessionExpired`, `trackPaymentSliderClick`, `trackPaymentCheckoutClick`.
    - Remove all 17 previously exported handler references.
    - _Requirements: 1.2, 1.3_

  - [ ]\* 1.5 Write unit tests for `ga4.js` namespace and handler shapes
    - Verify `window.GA4` has exactly 10 keys (no more, no less) after script load.
    - Verify each of the 6 new handlers is `typeof === 'function'`.
    - Verify removed handlers (`trackCheckoutOpened`, `trackBeginCheckout`, etc.) are `undefined` on `window.GA4`.
    - Verify `trackPaymentPageView()` dispatches `'payment_page_view'` (spy on `_dispatchEvent` or `gtag`).
    - Verify `trackPaymentCheckoutClick({ outcome: 'success' })` passes `outcome: 'success'` through to dispatch.
    - Verify `GA4.init(null)` does not throw and sets context to safe defaults.
    - Verify `gtag` undefined guard: when `gtag` is not defined, no `ReferenceError` is thrown.
    - _Requirements: 1.2, 1.3, 2.1, 7.1, 8.2, 8.4_

  - [ ]\* 1.6 Write property test — P1: one-shot guard on `payment_page_view`
    - **Property 1: One-shot guard on payment_page_view**
    - For any N in [1..20], call `GA4.trackPaymentPageView()` N times; assert dispatch count === 1.
    - Use `fc.integer({ min: 1, max: 20 })` and a `gtag` spy to count calls.
    - **Validates: Requirements 2.2**

  - [ ]\* 1.7 Write property test — P2: init resets the one-shot guard
    - **Property 2: Init resets the one-shot guard (round-trip)**
    - For any two random init bodies A and B: `GA4.init(A)` → `GA4.trackPaymentPageView()` → `GA4.init(B)` → `GA4.trackPaymentPageView()`; assert total dispatch count === 2.
    - Use `fc.record({ order: fc.object(), merchant: fc.object() })` for bodies.
    - **Validates: Requirements 2.3**

  - [ ]\* 1.8 Write property test — P3: no guard on `payment_user_cancel`
    - **Property 3: payment_user_cancel has no one-shot guard**
    - For any N in [1..20], call `GA4.trackPaymentUserCancel()` N times; assert dispatch count === N.
    - **Validates: Requirements 4.5**

  - [ ]\* 1.9 Write property test — P4: silent-fail contract
    - **Property 4: Silent-fail — no exception escapes any handler**
    - For each of the 10 public handlers, inject a throwing stub at `_dispatchEvent` and call the handler; assert no exception propagates and no `console` method is called.
    - Use `fc.constantFrom(...handlerNames)` to iterate all handlers.
    - **Validates: Requirements 8.1, 8.2**

  - [ ]\* 1.10 Write property test — P5: parameter filtering correctness
    - **Property 5: Parameter filtering correctness**
    - For random tag parameter configs and random `mergedParams`, assert `_filterParamsForTag` includes a param iff all three conditions hold (`isActive===true`, `param.event===eventName`, key exists in `mergedParams` with defined value).
    - **Validates: Requirements 10.1, 10.2**

  - [ ]\* 1.11 Write property test — P6: outcome passthrough
    - **Property 6: outcome values for payment_checkout_click are passed through unchanged**
    - For any string `v` (valid and arbitrary), `GA4.trackPaymentCheckoutClick({ outcome: v })` shall forward the exact `v` to `_dispatchEvent` without modification.
    - Use `fc.string()` for `v`.
    - **Validates: Requirements 7.1, 7.9**

  - [ ]\* 1.12 Write property test — P7: `time_on_page` is non-negative integer
    - **Property 7: time_on_page is always a non-negative integer**
    - For any call to each of the 6 handlers after `GA4.init()`, assert `Number.isInteger(time_on_page) && time_on_page >= 0` on the dispatched payload.
    - **Validates: Requirements 2.4, 3.4, 4.3, 5.3, 6.3, 7.9**

  - [ ]\* 1.13 Write property test — P8: per-tag gtag() throw continuity
    - **Property 8: \_dispatchEvent continues after a per-tag gtag() throw**
    - For N ≥ 2 active tags where one tag's `gtag()` throws, assert all N-1 remaining tags still receive their dispatch; the overall call does not propagate an exception.
    - **Validates: Requirements 8.3**

  - [ ]\* 1.14 Write property test — P9: event params take precedence over context
    - **Property 9: Event params take precedence over context in merged payload**
    - For any key K in both context and `params`, assert `mergedParams[K] === params[K]`.
    - **Validates: Requirements 9.2**

  - [ ]\* 1.15 Write property test — P10: re-init fully replaces context
    - **Property 10: Re-init fully replaces context**
    - After `GA4.init(A)` → `GA4.init(B)` where A and B have disjoint unique keys, assert no key exclusive to A exists in `GA4.getContext()`.
    - **Validates: Requirements 9.4**

- [x] 2. Update `public/js/curacao.js` — 5 call-site changes
  - [x] 2.1 Add `GA4.trackPaymentPageView()` in `window.onload`
    - In the `window.onload` handler, insert `GA4.trackPaymentPageView();` as the very first statement, before the call to `initializePanels()`.
    - _Requirements: 11.1_

  - [x] 2.2 Replace `trackSelectPaymentMethod` with `trackPaymentMethodSelected` in `swichPanel`
    - Remove the `GA4.trackSelectPaymentMethod(panelToMethod[type] || 'unknown')` call.
    - Add `GA4.trackPaymentMethodSelected({ payment_method: panelToMethod[type] || 'unknown' })` in its place, still guarded by `if (isUserClick)`.
    - Ensure the `panelToMethod` map covers all five panel IDs: `pnlcards`, `pnlupiwallet`, `pnlbank`, `pnlqrcode`, `pnlbank_transfer`.
    - _Requirements: 11.2, 3.2_

  - [x] 2.3 Replace dual checkout calls with `trackPaymentCheckoutClick({ outcome: 'initiated' })` in `sendPaymentDataToAnet`
    - Remove `GA4.trackCheckoutOpened()` and `GA4.trackBeginCheckout()`.
    - Add `GA4.trackPaymentCheckoutClick({ outcome: 'initiated' });` as the very first statement inside `sendPaymentDataToAnet`, before `toggleSubmitButton(true)`.
    - _Requirements: 11.3, 7.2_

  - [x] 2.4 Replace success-path call in `paymentFormUpdate`
    - In the `.then()` success branch (both `data.success && data.url` and the `data.url` fallback block), replace `GA4.trackPaymentSuccess(getCurrentPaymentMethodCuracao())` with `GA4.trackPaymentCheckoutClick({ outcome: 'success' })`.
    - _Requirements: 11.4, 7.3_

  - [x] 2.5 Replace error-path call in `paymentFormUpdate`
    - In the `.catch()` block, replace `GA4.trackPaymentFailed(httpStatus, errorReason, getCurrentPaymentMethodCuracao())` with `GA4.trackPaymentCheckoutClick({ outcome: 'failed', http_status: httpStatus })`.
    - _Requirements: 11.5, 7.4_

  - [ ]\* 2.6 Write unit tests for `curacao.js` call-site correctness
    - `swichPanel` with `isUserClick = true`: `trackPaymentMethodSelected` called with correct `payment_method` for each of the 5 panel IDs.
    - `swichPanel` with `isUserClick = false`: `trackPaymentMethodSelected` NOT called.
    - `swichPanel` with unknown panel type: `payment_method` equals `'unknown'`.
    - `sendPaymentDataToAnet`: `trackPaymentCheckoutClick({ outcome: 'initiated' })` called before `toggleSubmitButton`.
    - `paymentFormUpdate` success path: `trackPaymentCheckoutClick({ outcome: 'success' })` called.
    - `paymentFormUpdate` error path: `trackPaymentCheckoutClick({ outcome: 'failed', http_status: … })` called.
    - No removed handler (`trackCheckoutOpened`, `trackBeginCheckout`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackSelectPaymentMethod`) is called anywhere in `curacao.js`.
    - _Requirements: 11.1–11.6_

- [x] 3. Update `public/js/checkout_enbd.js` — 6 call-site changes
  - [x] 3.1 Add `GA4.trackPaymentPageView()` in `DOMContentLoaded`
    - In the `DOMContentLoaded` listener body, add `GA4.trackPaymentPageView();` as the very first statement, before the `getPaymentData()` call and before any other `GA4.*` invocations.
    - _Requirements: 12.1_

  - [x] 3.2 Replace dual tab-click calls with `trackPaymentMethodSelected` in `initializeTabSwitching`
    - Remove both `GA4.trackPaymentMethodSelected(this)` and `GA4.trackSelectPaymentMethod(this)`.
    - Add the standardized call:
      ```js
      const knownTabs = ['points-only', 'card-only', 'card-points', 'easy-payment'];
      const tabName = this.getAttribute('data-tab');
      GA4.trackPaymentMethodSelected({
      	payment_method: knownTabs.includes(tabName) ? tabName : 'unknown',
      });
      ```
    - _Requirements: 12.2, 3.3_

  - [x] 3.3 Replace dual session-expiry calls in `handleSessionExpiry` (inside `initializeSessionTimer`)
    - Remove `GA4.trackSessionExpired()`.
    - Keep only `GA4.trackPaymentSessionExpired()` (already present as the second call — remove the first legacy call).
    - _Requirements: 12.3, 5.2_

  - [x] 3.4 Replace dual cancel calls in `initializeBackButton` yes-btn handler
    - Remove `GA4.trackTransactionCancelled()` and `GA4.trackPaymentCancelled()`.
    - Add `GA4.trackPaymentUserCancel();` in their place, before the `callCancelAPI(…)` call.
    - _Requirements: 12.4, 4.2_

  - [x] 3.5 Add `GA4.trackPaymentSliderClick` inside `handleSliderInput` in `initializeSlider`
    - After the `updatePointsUI(roundedValue)` call inside `handleSliderInput`, add:
      ```js
      GA4.trackPaymentSliderClick({ points_value: roundedValue });
      ```
    - _Requirements: 12.5, 6.2_

  - [x] 3.6 Replace all legacy checkout/success/error calls in `initializePaymentButton`
    - This applies to **both** the standard NGENIUS payment path and the EPP (Easy Payment Plan) path inside `initializePaymentButton`:
      - Pay button click — remove `GA4.trackBeginCheckout()`, `GA4.trackCheckoutOpened()`, `GA4.trackPayButtonClicked(…)`; add `GA4.trackPaymentCheckoutClick({ outcome: 'initiated' })` as the first statement before any async work.
      - Success path — remove `GA4.trackEvent('payment_submitted', …)` and `GA4.trackPaymentSuccess(…)`; add `GA4.trackPaymentCheckoutClick({ outcome: 'success' })`.
      - API error path — remove `GA4.trackPaymentApiError(…)` and `GA4.trackPaymentFailed(…)`; add `GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: response.status })`.
      - Network error path — remove `GA4.trackPaymentFailed(0, …)`; add `GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: 0 })`.
    - _Requirements: 12.6–12.9, 7.5–7.8_

  - [ ]\* 3.7 Write unit tests for `checkout_enbd.js` call-site correctness
    - `DOMContentLoaded`: `trackPaymentPageView` is the first GA4 call.
    - `initializeTabSwitching` click: `trackPaymentMethodSelected({ payment_method: 'card-only' })` for known tab; `{ payment_method: 'unknown' }` for unrecognised `data-tab`.
    - `handleSessionExpiry`: `trackPaymentSessionExpired()` called once; `trackSessionExpired` NOT called.
    - `initializeBackButton` yes-btn: `trackPaymentUserCancel()` called once before `callCancelAPI`.
    - `initializeBackButton` no-btn: `trackPaymentUserCancel()` NOT called.
    - `initializeSlider` handleSliderInput: `trackPaymentSliderClick({ points_value: roundedValue })` called after `updatePointsUI`.
    - `initializePaymentButton` pay-click (both paths): `trackPaymentCheckoutClick({ outcome: 'initiated' })` called first.
    - `initializePaymentButton` success (both paths): `trackPaymentCheckoutClick({ outcome: 'success' })` called.
    - `initializePaymentButton` API error (both paths): `trackPaymentCheckoutClick({ outcome: 'error', http_status: … })` called.
    - `initializePaymentButton` network error (both paths): `trackPaymentCheckoutClick({ outcome: 'error', http_status: 0 })` called.
    - No removed handler (`trackCheckoutOpened`, `trackBeginCheckout`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackPaymentCancelled`, `trackBackButtonClicked`, `trackTransactionCancelled`, `trackSelectPaymentMethod`, `trackSessionExpired`) is called anywhere in `checkout_enbd.js`.
    - _Requirements: 12.1–12.10_

- [ ] 4. Checkpoint — verify all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Verify removal of all legacy handler calls across both page files
  - [x] 5.1 Grep `curacao.js` for removed handler names
    - Search `curacao.js` for any remaining calls to: `trackCheckoutOpened`, `trackBeginCheckout`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackPaymentCancelled`, `trackPaymentSessionExpired`, `trackSessionExpired`, `trackBackButtonClicked`, `trackTransactionCancelled`, `trackSelectPaymentMethod`.
    - All results must be zero. Fix any found occurrence.
    - _Requirements: 11.6_

  - [x] 5.2 Grep `checkout_enbd.js` for removed handler names
    - Search `checkout_enbd.js` for any remaining calls to: `trackCheckoutOpened`, `trackBeginCheckout`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackPaymentCancelled`, `trackBackButtonClicked`, `trackTransactionCancelled`, `trackSelectPaymentMethod`, `trackSessionExpired`, `trackTransactionCancelled`.
    - All results must be zero. Fix any found occurrence.
    - _Requirements: 12.10_

  - [x] 5.3 Verify `window.GA4` namespace shape in integration smoke test
    - After loading `ga4.js` in a headless JS environment (or test harness), assert `Object.keys(window.GA4).length === 10` and each expected key is present.
    - Assert `GA4.init()` with a realistic `intentApiBody` populates at minimum: `payflow_txn_id`, `merchant_order_token`, `merchant_id`, `merchant_name`, `payment_page`, `currency`, `amount`.
    - Assert `GA4.init()` with empty `ga4Tags` array: subsequent handler calls return normally without errors.
    - _Requirements: 1.3, 9.1, 10.3_

- [ ] 6. Final checkpoint — ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP delivery.
- All three files are vanilla ES5-compatible JavaScript (no modules, no build step required).
- Property tests use [fast-check](https://github.com/dubzzz/fast-check) with `numRuns: 100, verbose: true`.
- The `_filterParamsForTag` function and `_dispatchEvent` internals are **not** rewritten — only the event allowlist guard and per-tag `try/catch` are added.
- No EJS templates, GA4 partial, or merchant model files are touched (Requirement 13).
- The `trackEvent` generic handler is preserved unchanged on `window.GA4`; it bypasses the `STANDARDIZED_EVENTS` allowlist only when called directly by host-page code (the allowlist check sits in `_dispatchEvent`).

## Task Dependency Graph

```json
{
	"waves": [
		{ "id": 0, "tasks": ["1.1", "1.2"] },
		{ "id": 1, "tasks": ["1.3"] },
		{ "id": 2, "tasks": ["1.4"] },
		{
			"id": 3,
			"tasks": ["1.5", "1.6", "1.7", "1.8", "1.9", "1.10", "1.11", "1.12", "1.13", "1.14", "1.15", "2.1", "3.1"]
		},
		{ "id": 4, "tasks": ["2.2", "2.3", "3.2", "3.3", "3.4", "3.5"] },
		{ "id": 5, "tasks": ["2.4", "2.5", "3.6"] },
		{ "id": 6, "tasks": ["2.6", "3.7"] },
		{ "id": 7, "tasks": ["5.1", "5.2", "5.3"] }
	]
}
```
