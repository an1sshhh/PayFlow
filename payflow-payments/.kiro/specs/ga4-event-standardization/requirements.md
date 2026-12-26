# Requirements Document

## Introduction

The GA4 Event Standardization Refactor consolidates the fragmented, ad-hoc Google Analytics 4 (GA4) event names used across the two PayFlow host pages (`hostpage_curacao` and `seamless_enbd`) into a single, consistent, 6-event taxonomy. The shared `public/js/ga4.js` module exposes the `window.GA4` namespace; its core `_dispatchEvent` engine is retained while its public API is replaced with six new standardized handler functions. Both page-specific JS files (`curacao.js`, `checkout_enbd.js`) are updated to call only these new handlers at the correct trigger points. No EJS template structure, GA4.init() call signatures, or the `views/partials/ga4_tracking.ejs` partial are modified.

## Glossary

- **GA4_Module**: The `public/js/ga4.js` browser script that exposes `window.GA4` and drives all analytics dispatch.
- **GA4_Context**: The flat key-value map populated by `GA4.init()` from order and merchant data; available to every event handler.
- **\_dispatchEvent**: The internal engine inside `GA4_Module` that iterates active `ga4Tags`, filters parameters per tag, and calls `gtag()`.
- **Standardized_Event**: One of the six canonical event names defined in this spec (`payment_page_view`, `payment_method_selected`, `payment_user_cancel`, `payment_session_expired`, `payment_slider_click`, `payment_checkout_click`).
- **Curacao_Page**: The payment page served by `views/hostpage_curacao.ejs` with client logic in `public/js/curacao.js`.
- **ENBD_Page**: The payment page served by `views/seamless_enbd.ejs` with client logic in `public/js/checkout_enbd.js`.
- **ga4Tags**: The array of tag configuration objects stored on the merchant model; each tag has `uuid`, `name`, `tag` (measurement ID), `isActive`, and `parameters[]`.
- **Parameter**: A single entry in `ga4Tags[].parameters[]` with fields `uuid`, `name`, `parameter`, `event`, and `isActive`. The `event` field maps to a Standardized_Event name.
- **One-shot_Guard**: A boolean flag inside GA4_Module that prevents a specific event from being dispatched more than once per page load.
- **Silent-fail**: A pattern where any exception inside an analytics function is caught and discarded so payment flows are never interrupted.
- **Outcome**: One of four string values — `'initiated'`, `'success'`, `'failed'`, or `'error'` — that describes the stage or result of a payment attempt.
- **Slider_Interaction**: Any `input` DOM event on the `pointsSlider` element on the ENBD_Page, including drag, click, and keyboard-driven changes.

---

## Requirements

### Requirement 1: Standardized Event Taxonomy

**User Story:** As a merchant analytics administrator, I want GA4 events to use a fixed set of canonical names, so that I can configure `ga4Tags.parameters[].event` values once and rely on them being stable across both payment pages.

#### Acceptance Criteria

1. THE GA4_Module SHALL recognise exactly six event names as Standardized_Events for the purposes of `_dispatchEvent` matching: `payment_page_view`, `payment_method_selected`, `payment_user_cancel`, `payment_session_expired`, `payment_slider_click`, and `payment_checkout_click`; any other string passed to `_dispatchEvent` SHALL be silently ignored (no gtag call made).
2. THE `window.GA4` namespace SHALL expose each Standardized_Event handler such that `typeof window.GA4.trackPaymentPageView === 'function'`, `typeof window.GA4.trackPaymentMethodSelected === 'function'`, `typeof window.GA4.trackPaymentUserCancel === 'function'`, `typeof window.GA4.trackPaymentSessionExpired === 'function'`, `typeof window.GA4.trackPaymentSliderClick === 'function'`, and `typeof window.GA4.trackPaymentCheckoutClick === 'function'` are all `true` after the module loads.
3. THE `window.GA4` namespace SHALL expose exactly the following ten properties after the module loads: `init`, `getContext`, `getContextValue`, `trackEvent`, `trackPaymentPageView`, `trackPaymentMethodSelected`, `trackPaymentUserCancel`, `trackPaymentSessionExpired`, `trackPaymentSliderClick`, and `trackPaymentCheckoutClick`; all previously exposed handler functions not in this set SHALL be removed.
4. WHEN the `_dispatchEvent` engine is called with a Standardized_Event name, THE GA4_Module SHALL match it against `parameter.event` values using exact string comparison (case-sensitive, no trimming).

---

### Requirement 2: payment_page_view Handler

**User Story:** As a product analyst, I want a single `payment_page_view` event to fire exactly once per page load on both payment pages, so that session counts and funnel entry metrics are accurate.

#### Acceptance Criteria

1. THE GA4_Module SHALL provide a `trackPaymentPageView` handler that dispatches the `payment_page_view` event and accepts an optional `params` object (may be omitted or `null`).
2. WHEN `trackPaymentPageView` is called more than once during a single page session (between calls to `GA4.init()`), THE GA4_Module SHALL dispatch `payment_page_view` only on the first call; all subsequent calls SHALL return immediately without dispatching.
3. WHEN `GA4.init()` is called, THE GA4_Module SHALL reset the One-shot_Guard so that the next call to `trackPaymentPageView` dispatches the event again.
4. THE GA4_Module SHALL include `time_on_page` (whole number of seconds elapsed since `GA4.init()` was last called, non-negative integer) in every `payment_page_view` dispatch payload.
5. IF a synchronous exception is thrown anywhere inside `trackPaymentPageView` (including inside `_dispatchEvent`), THEN THE GA4_Module SHALL catch it, return `undefined`, and produce no `console` output.

---

### Requirement 3: payment_method_selected Handler

**User Story:** As a product analyst, I want a `payment_method_selected` event to fire each time a user actively selects a payment tab or method on either page, so that method preference data is captured.

#### Acceptance Criteria

1. THE GA4_Module SHALL provide a `trackPaymentMethodSelected` handler that dispatches the `payment_method_selected` event and accepts an optional `params` object.
2. WHEN `trackPaymentMethodSelected` is called on the Curacao_Page as a result of a user-initiated tab click (`isUserClick === true` in `swichPanel`), THE Curacao_Page SHALL pass a `params` object with a `payment_method` key set to one of the strings in the Curacao panel-to-method map: `'cards'` (for `pnlcards`), `'upi_wallet'` (for `pnlupiwallet`), `'netbanking'` (for `pnlbank`), `'qrcode'` (for `pnlqrcode`), `'bank_transfer'` (for `pnlbank_transfer`), or `'unknown'` for any unrecognised panel; the handler SHALL NOT be called when `isUserClick` is falsy.
3. WHEN `trackPaymentMethodSelected` is called on the ENBD_Page after a user clicks a tab button, THE ENBD_Page SHALL pass a `params` object with a `payment_method` key set to the button's `data-tab` attribute value if it is one of `'points-only'`, `'card-only'`, `'card-points'`, or `'easy-payment'`; IF the attribute is absent or not in this set, THE ENBD_Page SHALL pass `'unknown'` as the value.
4. THE GA4_Module SHALL automatically append `time_on_page` (whole seconds since `GA4.init()`) to the dispatch payload before calling `_dispatchEvent`; the caller does not need to include it.
5. IF a synchronous exception is thrown anywhere inside `trackPaymentMethodSelected`, THEN THE GA4_Module SHALL catch it, return `undefined`, and produce no `console` output.

---

### Requirement 4: payment_user_cancel Handler

**User Story:** As a product analyst, I want a single `payment_user_cancel` event to fire whenever a user voluntarily exits the payment flow (back button tap, cancel confirmation), so that voluntary abandonment is tracked consistently.

#### Acceptance Criteria

1. THE GA4_Module SHALL provide a `trackPaymentUserCancel` handler that dispatches the `payment_user_cancel` event and accepts an optional `params` object with no required keys.
2. WHEN a user taps the back button on the ENBD_Page and then clicks the "Yes" button in the cancel confirmation modal, THE ENBD_Page SHALL call `GA4.trackPaymentUserCancel()` exactly once before initiating the cancel API call; THE ENBD_Page SHALL NOT call `GA4.trackPaymentUserCancel()` when the user dismisses the modal by clicking "No".
3. THE GA4_Module SHALL include `time_on_page` (elapsed seconds since `GA4.init()` was called, non-negative integer) in every `payment_user_cancel` dispatch payload.
4. IF a synchronous exception is thrown anywhere inside `trackPaymentUserCancel`, THEN THE GA4_Module SHALL catch it, return `undefined`, and produce no `console` output.
5. WHEN `GA4.trackPaymentUserCancel()` is called a second time within the same page session (e.g., rapid repeated taps), THE GA4_Module SHALL dispatch the event again; there is no One-shot_Guard on this handler.
6. WHEN a user confirms cancellation on the Curacao_Page (if a cancel path exists), THE Curacao_Page SHALL call `GA4.trackPaymentUserCancel()` exactly once before initiating any redirect or cancel logic.

---

### Requirement 5: payment_session_expired Handler

**User Story:** As a product analyst, I want a `payment_session_expired` event to fire when the countdown timer reaches zero, so that session timeout abandonment is measured separately from user-initiated cancellation.

#### Acceptance Criteria

1. THE GA4_Module SHALL provide a `trackPaymentSessionExpired` handler that dispatches the `payment_session_expired` event and accepts an optional `params` object.
2. WHEN the session countdown timer transitions to zero on the ENBD_Page (the `remainingSeconds <= 0` condition in the `setInterval` callback), THE ENBD_Page SHALL call `GA4.trackPaymentSessionExpired()` exactly once; the cancel API call SHALL proceed regardless of whether `GA4.trackPaymentSessionExpired()` throws or succeeds.
3. THE GA4_Module SHALL include `time_on_page` (elapsed seconds since `GA4.init()` was called, non-negative integer) in every `payment_session_expired` dispatch payload.
4. IF a synchronous exception is thrown anywhere inside `trackPaymentSessionExpired`, THEN THE GA4_Module SHALL catch it, return `undefined`, and produce no `console` output.

---

### Requirement 6: payment_slider_click Handler

**User Story:** As a product analyst, I want a `payment_slider_click` event to fire when the user interacts with the points slider on the ENBD_Page, so that points-redemption engagement is measurable.

#### Acceptance Criteria

1. THE GA4_Module SHALL provide a `trackPaymentSliderClick` handler that dispatches the `payment_slider_click` event and accepts an optional `params` object; IF `params` is `null`, `undefined`, or not a plain object, THE GA4_Module SHALL treat it as an empty object.
2. WHEN an `input` DOM event fires on the `pointsSlider` element on the ENBD_Page, THE ENBD_Page SHALL call `GA4.trackPaymentSliderClick()` with a `params` object containing a `points_value` key set to the post-snap numeric value of the slider (the value after step-rounding has been applied, coerced with `_safeNumber()` so that `NaN` and `null` become `0`).
3. THE GA4_Module SHALL include `time_on_page` (whole seconds since `GA4.init()`) in every `payment_slider_click` dispatch payload.
4. IF a synchronous exception is thrown anywhere inside `trackPaymentSliderClick`, THEN THE GA4_Module SHALL catch it, return `undefined`, and produce no `console` output.

---

### Requirement 7: payment_checkout_click Handler

**User Story:** As a product analyst, I want a `payment_checkout_click` event to fire when the user submits a payment, and to include outcome information, so that the pay button engagement and payment outcomes can be tracked in a single event stream.

#### Acceptance Criteria

1. THE GA4_Module SHALL provide a `trackPaymentCheckoutClick` handler that dispatches the `payment_checkout_click` event and accepts an optional `params` object.
2. WHEN the user clicks the pay/submit button on the Curacao_Page, THE Curacao_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'initiated' })` as the first statement inside `sendPaymentDataToAnet`, before any form validation or call to `Accept.dispatchData`.
3. WHEN the Curacao_Page fetch to `/core/payment/response/:orderid` returns a 2xx HTTP status and parseable JSON, THE Curacao_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'success' })` before redirecting.
4. IF the Curacao_Page fetch returns a non-2xx HTTP status or the request fails at the network level (no HTTP response), THE Curacao_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'failed', http_status: <integer> })` where `http_status` is the numeric HTTP status code, or `0` if no status code is available.
5. WHEN the user clicks the final pay button on the ENBD_Page, THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'initiated' })` synchronously before the payment API request is dispatched.
6. WHEN the ENBD_Page payment API responds with a 2xx HTTP status, THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'success' })` before redirecting.
7. WHEN the ENBD_Page payment API returns a non-2xx HTTP status, THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: <integer> })` where `http_status` is the numeric HTTP status code.
8. WHEN the ENBD_Page payment request fails at the network level (fetch rejects with no HTTP response), THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: 0 })`.
9. THE GA4_Module SHALL include `time_on_page` (whole seconds since `GA4.init()`) in every `payment_checkout_click` dispatch payload.
10. IF a synchronous exception is thrown anywhere inside `trackPaymentCheckoutClick`, THEN THE GA4_Module SHALL catch it, return `undefined`, and produce no `console` output.

---

### Requirement 8: Silent-fail Contract

**User Story:** As a payments engineer, I want all GA4 analytics calls to be completely safe to call from any payment flow context, so that an analytics failure can never block, delay, or error out a payment transaction.

#### Acceptance Criteria

1. THE GA4_Module SHALL wrap the body of each of the following functions in a `try/catch` block: `init`, `getContext`, `getContextValue`, `trackEvent`, `trackPaymentPageView`, `trackPaymentMethodSelected`, `trackPaymentUserCancel`, `trackPaymentSessionExpired`, `trackPaymentSliderClick`, and `trackPaymentCheckoutClick`.
2. WHEN a synchronous exception is thrown inside any handler, THE GA4_Module SHALL catch the exception, return a safe fallback value (`undefined` for void handlers; `{}` for `getContext`; `undefined` for `getContextValue`), and produce no `console` output (no `console.error`, `console.warn`, or `console.log`).
3. WHEN `_dispatchEvent` iterates over active tags and `gtag()` throws during processing of one tag, THE GA4_Module SHALL catch that exception and continue processing the remaining tags so that subsequent tags are not skipped.
4. WHEN `gtag` is not defined on the global scope (e.g., the gtag.js script was blocked or failed to load), THE GA4_Module SHALL check `typeof gtag === 'function'` before each call and skip the dispatch without throwing a `ReferenceError`.

---

### Requirement 9: GA4 Context Propagation

**User Story:** As a merchant analytics administrator, I want every event to automatically carry the transaction and merchant identifiers set at init time, so that I can correlate GA4 events with PayFlow transactions without custom tagging on each call.

#### Acceptance Criteria

1. WHEN `GA4.init()` is called with a non-null object that contains `order` and `merchant` sub-objects, THE GA4_Module SHALL populate the GA4_Context with at minimum the following keys: `payflow_txn_id` (string, default `''`), `merchant_order_token` (string, default `''`), `merchant_id` (string, default `''`), `merchant_name` (string, default `''`), `payment_page` (string, default `''`), `currency` (string, default `''`), and `amount` (number, default `0`).
2. WHEN `_dispatchEvent` is called, THE GA4_Module SHALL merge the GA4_Context with the event-specific `params` before filtering; event-specific `params` values SHALL take precedence over GA4_Context values for the same key.
3. IF `GA4.init()` is called with `null`, `undefined`, or a non-object value as `intentApiBody`, THEN THE GA4_Module SHALL populate all GA4_Context keys with their defined safe defaults and SHALL NOT throw a synchronous exception.
4. WHEN `GA4.init()` is called a second time (re-initialization), THE GA4_Module SHALL fully replace the previous GA4_Context with a new context derived from the new `intentApiBody`; no keys from the previous context SHALL persist.

---

### Requirement 10: Backward-compatible Tag Parameter Filtering

**User Story:** As a merchant analytics administrator, I want the parameter filtering logic to remain unchanged, so that existing `ga4Tags` database configurations are not broken by this refactor.

#### Acceptance Criteria

1. THE GA4_Module SHALL retain the `_filterParamsForTag(tag, eventName, mergedParams)` function with identical behavior: for a given tag, only parameters where `isActive === true`, `parameter.event === eventName` (exact string match, case-sensitive), and `parameter.parameter` exists as a key in `mergedParams` with a defined value SHALL be included in the dispatch payload; all other parameters SHALL be excluded.
2. WHEN a tag has no active parameters matching the dispatched event name, THE GA4_Module SHALL skip calling `gtag()` for that tag entirely; IF `mergedParams` is `null`, `undefined`, or an empty object, the same skip rule applies.
3. WHEN `ga4Tags` is an empty array or `GA4.init()` is called without a second argument, THE GA4_Module SHALL complete initialization without throwing a synchronous exception or producing an unhandled promise rejection, and subsequent handler calls SHALL return normally without dispatching any events.
4. THE GA4_Module SHALL continue to dispatch events to all active tags (where `tag.isActive === true`) rather than only the first matching tag; inactive tags SHALL receive no dispatches.

---

### Requirement 11: Page Integration — Curacao Page

**User Story:** As a developer maintaining the Curacao payment page, I want `curacao.js` to call only the new standardized GA4 handlers at the correct trigger points, so that the Curacao page emits consistent events.

#### Acceptance Criteria

1. WHEN `window.onload` fires on the Curacao_Page, THE Curacao_Page SHALL call `GA4.trackPaymentPageView()` once, independently of any `swichPanel` call, so that the page view event fires whether or not a panel switch occurs during load.
2. WHEN a user clicks a payment panel tab on the Curacao_Page and `isUserClick === true` in `swichPanel`, THE Curacao_Page SHALL call `GA4.trackPaymentMethodSelected({ payment_method: <value> })` using the following panel-to-value map: `pnlcards` → `'cards'`, `pnlupiwallet` → `'upi_wallet'`, `pnlbank` → `'netbanking'`, `pnlqrcode` → `'qrcode'`, `pnlbank_transfer` → `'bank_transfer'`, and any unrecognised panel type → `'unknown'`; the handler SHALL NOT be called when `isUserClick` is falsy.
3. WHEN the user clicks the pay/submit button on the Curacao_Page, THE Curacao_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'initiated' })` as the first statement inside `sendPaymentDataToAnet`, before any form validation or call to `Accept.dispatchData`.
4. WHEN the Curacao_Page fetch to `/core/payment/response/:orderid` returns a 2xx HTTP status and parseable JSON, THE Curacao_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'success' })` before any redirect.
5. IF the Curacao_Page fetch returns a non-2xx HTTP status or the request fails at the network level, THE Curacao_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'failed', http_status: <integer> })` where `http_status` is the numeric HTTP status code or `0` when no status is available.
6. THE Curacao_Page SHALL NOT call any of the following removed handler functions: `trackCheckoutOpened`, `trackBeginCheckout`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackPaymentCancelled`, `trackPaymentSessionExpired`, `trackSessionExpired`, `trackBackButtonClicked`, `trackTransactionCancelled`, `trackSelectPaymentMethod`.

---

### Requirement 12: Page Integration — ENBD Page

**User Story:** As a developer maintaining the ENBD payment page, I want `checkout_enbd.js` to call only the new standardized GA4 handlers at the correct trigger points, so that the ENBD page emits consistent events.

#### Acceptance Criteria

1. WHEN the ENBD_Page's `DOMContentLoaded` event fires, THE ENBD_Page SHALL call `GA4.trackPaymentPageView()` exactly once as the first GA4 call in the handler, before any other `GA4.*` calls.
2. WHEN a user clicks a tab button on the ENBD_Page, THE ENBD_Page SHALL call `GA4.trackPaymentMethodSelected({ payment_method: <value> })` where `<value>` is the button's `data-tab` attribute value if it is one of `'points-only'`, `'card-only'`, `'card-points'`, or `'easy-payment'`; IF the attribute is absent or unrecognised, THE ENBD_Page SHALL pass `'unknown'`.
3. WHEN the session countdown timer transitions to zero on the ENBD_Page, THE ENBD_Page SHALL call `GA4.trackPaymentSessionExpired()` exactly once; THE ENBD_Page SHALL NOT call the old `trackSessionExpired` handler at this trigger point.
4. WHEN a user clicks the "Yes" button in the cancel confirmation modal on the ENBD_Page, THE ENBD_Page SHALL call `GA4.trackPaymentUserCancel()` exactly once before calling the cancel API; THE ENBD_Page SHALL NOT call `GA4.trackPaymentUserCancel()` when the user clicks "No" to dismiss the modal.
5. WHEN an `input` DOM event fires on the `pointsSlider` element on the ENBD_Page, THE ENBD_Page SHALL call `GA4.trackPaymentSliderClick({ points_value: <post-snap-numeric-value> })` where the value is coerced via `_safeNumber()` (NaN and null become 0).
6. WHEN the user clicks the final pay button on the ENBD_Page, THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'initiated' })` synchronously before the payment API request is dispatched.
7. WHEN the ENBD payment API responds with a 2xx HTTP status, THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'success' })` before redirecting.
8. WHEN the ENBD payment API returns a non-2xx HTTP status, THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: <integer HTTP status code> })`.
9. WHEN the ENBD payment request fails at the network level (fetch rejects), THE ENBD_Page SHALL call `GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: 0 })`.
10. THE ENBD_Page SHALL NOT call any of the following removed handler functions: `trackCheckoutOpened`, `trackBeginCheckout`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackPaymentCancelled`, `trackBackButtonClicked`, `trackTransactionCancelled`, `trackSelectPaymentMethod`, `trackSessionExpired`.

---

### Requirement 13: No-op for Unchanged Infrastructure

**User Story:** As a developer, I want the EJS templates, the GA4 partial, and the merchant model to remain unchanged, so that the refactor has minimal blast radius and no server-side deployment risk.

#### Acceptance Criteria

1. THE `views/hostpage_curacao.ejs` file SHALL retain its existing `GA4.init({ order, merchant, payment_page: 'hostpage_curacao' }, window.__GA4_TAGS__)` call and `<%- include('partials/ga4_tracking', { ga4Tags: merchant.ga4Tags || [] }) %>` include with no modifications to arguments, attribute names, or surrounding script structure.
2. THE `views/seamless_enbd.ejs` file SHALL retain its existing `GA4.init({ order, merchant, payment_page: 'seamless_enbd' }, window.__GA4_TAGS__)` call and `<%- include('partials/ga4_tracking', ...) %>` include with no modifications.
3. THE `views/partials/ga4_tracking.ejs` file SHALL have an identical byte-for-byte content after the refactor; no lines SHALL be added, removed, or modified.
4. THE `src/database/models/merchant.js` Mongoose schema SHALL have identical content after the refactor; the `ga4Tags[].parameters[].event` field continues to store Standardized_Event name strings as its values.
