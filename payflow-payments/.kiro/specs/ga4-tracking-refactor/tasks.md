# Implementation Plan: GA4 Tracking Refactor

## Overview

Refactor the GA4 tracking system from duplicated inline code in page-specific JS files into a unified, configuration-driven `public/js/ga4.js` module. The implementation follows a bottom-up approach: build the core module first, update the EJS partial, wire backend renderers to pass the new `ga4Tags` data, integrate host pages, and finally remove legacy code.

## Tasks

- [x] 1. Create the unified GA4 module (`public/js/ga4.js`)
  - [x] 1.1 Create `public/js/ga4.js` with module structure and context management
    - Create the file exposing `window.GA4` namespace object
    - Implement `GA4.init(intentApiBody, ga4Tags)` that builds the flat context map from Intent API body (order + merchant sub-objects) with all keys from the Data Models table in the design
    - Implement `GA4.getContext()` and `GA4.getContextValue(key)` accessors
    - Store `_ga4Tags`, `_context`, `_pageLoadTimestamp`, and `_checkoutOpenedFired` as module-scoped variables
    - Apply safe defaults (empty strings for text, zero for numbers) when input is null/undefined/malformed
    - _Requirements: 2.1, 3.1, 3.2_

  - [x] 1.2 Implement parameter filtering and event dispatch engine
    - Implement `_filterParamsForTag(tag, eventName, mergedParams)` that returns only params where `isActive === true` AND `event === eventName` AND `param.parameter` key exists in context
    - Implement `_dispatchEvent(eventName, eventParams)` that merges context with event params, iterates active tags, filters params per tag, and calls `gtag('event', eventName, filteredPayload)` for each active tag
    - Guard all `gtag` calls with `typeof gtag === 'function'` check
    - Wrap all dispatch logic in try/catch for silent failure
    - _Requirements: 6.1, 6.2, 7.1, 7.2, 7.3, 8.3_

  - [x] 1.3 Implement all event handler functions
    - Implement `trackCheckoutOpened`, `trackBeginCheckout`, `trackPayButtonClicked`, `trackCheckPointsClicked`, `trackTransactionCancelled`, `trackBackButtonClicked`, `trackPaymentMethodSelected`, `trackSelectPaymentMethod`, `trackFormFieldFocused`, `trackFormFieldError`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentApiError`, `trackSessionExpired`, `trackCheckPointsSuccess`, `trackCheckPointsFailed`, `trackPaymentCancelled`, `trackPaymentTimeout`, `trackPaymentSessionExpired`, and generic `trackEvent`
    - Implement `_getTimeOnPage()` helper returning seconds since page load
    - Add duplicate-fire guard for `trackCheckoutOpened`
    - Each handler calls `_dispatchEvent` with its event name and event-specific params
    - _Requirements: 8.1, 8.2_

  - [x]\* 1.4 Write property tests for context initialization (Properties 1 & 2)
    - **Property 1: Context initialization round-trip**
    - **Property 2: Malformed input safety**
    - **Validates: Requirements 2.1, 3.1, 3.2**

  - [x]\* 1.5 Write property tests for parameter filtering (Property 3)
    - **Property 3: Parameter filtering correctness**
    - **Validates: Requirements 6.1, 6.2, 7.1, 7.2, 7.3**

  - [x]\* 1.6 Write property tests for event dispatch routing (Properties 5 & 6)
    - **Property 5: Event dispatch routing to active tags only**
    - **Property 6: Context merge preserves all fields**
    - **Validates: Requirements 5.1, 5.3, 3.3**

- [x] 2. Checkpoint - Verify GA4 module
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Update EJS partial for new `ga4Tags` schema
  - [x] 3.1 Rewrite `views/partials/ga4_tracking.ejs` for `ga4Tags` input
    - Replace the existing partial that uses `enableGaMeasurement` and `ga4MeasurementId` parameters
    - Accept `ga4Tags` array as the sole input parameter
    - Filter active tags: `const activeTags = (Array.isArray(ga4Tags) ? ga4Tags : []).filter(t => t.isActive === true)`
    - If `activeTags.length > 0`: load `gtag.js` using `activeTags[0].tag` as script source, call `gtag('config', ...)` for each active tag, embed full active tags as `window.__GA4_TAGS__ = <%- JSON.stringify(activeTags) %>`
    - If no active tags: emit `<script>window.__GA4_TAGS__ = [];</script>`
    - _Requirements: 4.1, 4.2, 4.3, 5.1, 5.2_

  - [x]\* 3.2 Write property test for active tag selection (Property 4)
    - **Property 4: Active tag selection for script loading**
    - **Validates: Requirements 4.1, 4.2, 4.3, 5.2**

- [x] 4. Update backend renderers to pass `ga4Tags`
  - [x] 4.1 Update `src/modules/payment/util.js` render data
    - In the ENBD/HyperPay seamless render block (~line 670): replace `ga4MeasurementId: process.env.GA4_MEASUREMENT_ID || 'G-CD695NECRE'` with `ga4Tags: merchantInfo.ga4Tags || []`
    - In the second render block (~line 869): replace `ga4MeasurementId: process.env.GA4_MEASUREMENT_ID || null` with `ga4Tags: merchantInfo.ga4Tags || []`
    - Ensure `ga4Tags` is available in the `merchant` object or at render_data root level as needed by the EJS partial include
    - _Requirements: 9.1, 9.2, 9.3_

  - [x] 4.2 Update `src/modules/payment/acquirers/netauthorize/nonseamless/index.js` render data
    - In `createOrder` method: remove `enableGaMeasurement`, `ga4MeasurementId`, and `ga4Properties` from the merchant object
    - Add `ga4Tags: merchantInfo.ga4Tags || []` to the merchant object
    - _Requirements: 9.1, 9.2, 10.3_

- [x] 5. Integrate host pages with the new GA4 module
  - [x] 5.1 Update `views/seamless_enbd.ejs` to use new partial and GA4 module
    - Change the `include('partials/ga4_tracking', ...)` call to pass `{ ga4Tags: merchant_info.ga4Tags || merchant.ga4Tags || [] }` instead of legacy fields
    - Add `<script src="/js/ga4.js"></script>` before `</body>`
    - Add initialization script: `GA4.init({ order: ..., merchant: ..., payment_page: 'seamless_enbd' }, window.__GA4_TAGS__)`
    - _Requirements: 2.3, 3.1, 4.1_

  - [x] 5.2 Update `views/hostpage_curacao.ejs` to use new partial and GA4 module
    - Change the `include('partials/ga4_tracking', ...)` call to pass `{ ga4Tags: merchant.ga4Tags || [] }` instead of legacy fields
    - Add `<script src="/js/ga4.js"></script>` before `</body>`
    - Add initialization script: `GA4.init({ order: ..., merchant: ..., payment_page: 'hostpage_curacao' }, window.__GA4_TAGS__)`
    - _Requirements: 2.3, 3.1, 4.1_

  - [x] 5.3 Replace inline GA4 calls in `public/js/checkout_enbd.js` with `GA4.*` calls
    - Replace all calls to `trackEvent(...)`, `trackCheckoutOpened(...)`, `trackPaymentMethodSelected(...)`, etc. with their `GA4.*` equivalents (e.g., `GA4.trackCheckoutOpened(...)`, `GA4.trackPaymentMethodSelected(...)`)
    - Remove the `initGA4Context(...)` call and replace with reliance on the `GA4.init(...)` call in the EJS template
    - _Requirements: 2.2, 10.1_

  - [x] 5.4 Replace inline GA4 calls in `public/js/curacao.js` with `GA4.*` calls
    - Replace all calls to `trackEventCuracao(...)`, `trackCheckoutOpenedCuracao(...)`, `trackPaymentMethodSelectedCuracao(...)`, etc. with their `GA4.*` equivalents
    - Remove the `initGA4ContextCuracao(...)` call and replace with reliance on the `GA4.init(...)` call in the EJS template
    - _Requirements: 2.2, 10.2_

- [x] 6. Checkpoint - Verify integration
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Remove legacy GA4 code
  - [x] 7.1 Remove all legacy GA4 functions and variables from `public/js/checkout_enbd.js`
    - Delete the entire GA4 TRACKING UTILITIES section including: `GA4_EVENTS` constant, all `_ga4_*` variables, `initGA4Context`, `getGA4Context`, `trackEvent`, `getTimeOnPage`, and all event-specific tracking functions (`trackCheckoutOpened`, `trackPaymentMethodSelected`, `trackFormFieldFocused`, `trackFormFieldError`, `trackCheckPointsClicked`, `trackCheckPointsSuccess`, `trackCheckPointsFailed`, `trackPayButtonClicked`, `trackPaymentSubmitted`, `trackPaymentApiError`, `trackSessionExpired`, `trackBackButtonClicked`, `trackTransactionCancelled`, `getCurrentPaymentMethod`, `trackSelectPaymentMethod_Custom`, `trackBeginCheckout`, `trackPaymentSuccess`, `trackPaymentFailed`, `trackPaymentCancelled`, `trackPaymentTimeout`, `trackPaymentSessionExpired`)
    - _Requirements: 10.1_

  - [x] 7.2 Remove all legacy GA4 functions and variables from `public/js/curacao.js`
    - Delete the entire GA4 TRACKING UTILITIES section including: `GA4_EVENTS_CURACAO` constant, all `_ga4c_*` variables, `initGA4ContextCuracao`, `getGA4ContextCuracao`, `trackEventCuracao`, `getTimeOnPageCuracao`, `filterGA4Params`, `trackMerchantDetails`, and all event-specific tracking functions with "Curacao" suffix
    - _Requirements: 10.2_

  - [x] 7.3 Remove legacy GA4 fields from backend render data
    - Verify and clean up any remaining references to `enableGaMeasurement`, `ga4MeasurementId` (env variable usage), or `ga4Properties` in backend files that pass data to views
    - Ensure no view template references the old field names
    - _Requirements: 10.3_

  - [x]\* 7.4 Write property test for embedded data security (Property 7)
    - **Property 7: Embedded data excludes sensitive fields**
    - **Validates: Requirements 9.3, 10.3**

- [x] 8. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document using fast-check
- Unit tests validate specific examples and edge cases
- The project uses Jest (`npm test`) as the test runner
- The GA4 module uses `window.GA4` global namespace pattern (no ES module bundling)
- All tracking code must be wrapped in try/catch for silent failure — analytics must never break payment flows

## Task Dependency Graph

```json
{
	"waves": [
		{ "id": 0, "tasks": ["1.1"] },
		{ "id": 1, "tasks": ["1.2", "3.1"] },
		{ "id": 2, "tasks": ["1.3", "1.4", "3.2"] },
		{ "id": 3, "tasks": ["1.5", "1.6", "4.1", "4.2"] },
		{ "id": 4, "tasks": ["5.1", "5.2"] },
		{ "id": 5, "tasks": ["5.3", "5.4"] },
		{ "id": 6, "tasks": ["7.1", "7.2", "7.3"] },
		{ "id": 7, "tasks": ["7.4"] }
	]
}
```
