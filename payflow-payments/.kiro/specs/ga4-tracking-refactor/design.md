# Design Document: GA4 Tracking Refactor

## Overview

This design describes the refactoring of the GA4 (Google Analytics 4) tracking system from duplicated, page-specific inline code into a unified, configuration-driven module. The current implementation has GA4 tracking functions inlined in both `checkout_enbd.js` and `curacao.js` with page-specific function names (e.g., `trackEventCuracao`, `trackEvent`), legacy merchant fields (`enableGaMeasurement`, `ga4MeasurementId`, `ga4Properties`), and tightly coupled DOM references.

The new system introduces a single `public/js/ga4.js` module that reads the merchant's `ga4Tags` configuration at runtime, performs parameter filtering based on per-tag and per-parameter activation flags and event-based mapping, and dispatches events to all active measurement IDs. This allows merchants to fully control their analytics from the dashboard without code changes.

### Key Design Decisions

1. **Single global module pattern** (not ES modules): The host pages use `<script>` tags without module bundling. The GA4 module exposes functions on `window.GA4` as a namespace object.
2. **Configuration-driven dispatching**: The module reads `ga4Tags` from a global variable (`window.__GA4_TAGS__`) embedded by the EJS partial, enabling fully merchant-configurable tracking.
3. **Context-as-flat-map**: The GA4 context stores all Intent API body fields as a flat key-value map so that any `parameter` field in the ga4Tags config can directly reference a context key.
4. **Silent failure**: All tracking code wraps in try/catch with no user-facing errors — analytics must never break payment flows.

## Architecture

```mermaid
flowchart TD
    subgraph Backend
        A[payment/util.js] -->|render data| B[EJS Template]
        C[netauthorize/nonseamless/index.js] -->|render data| B
        D[Merchant Model<br/>ga4Tags array] --> A
        D --> C
    end

    subgraph EJS Partial
        B --> E[ga4_tracking.ejs]
        E -->|loads gtag.js for active tags| F[gtag.js CDN]
        E -->|embeds config| G[window.__GA4_TAGS__]
    end

    subgraph Browser
        G --> H[public/js/ga4.js<br/>GA4 Module]
        I[Host Page JS] -->|calls GA4.trackEvent| H
        H -->|reads context| J[window.__GA4_CONTEXT__]
        H -->|dispatches filtered events| F
    end
```

### Data Flow

1. **Backend**: Renderer pulls `merchant.ga4Tags` from the database and passes it to the view template as part of the render data.
2. **EJS Partial** (`ga4_tracking.ejs`): Filters active tags, loads `gtag.js` using the first active tag's measurement ID, calls `gtag('config', ...)` for each active tag, and embeds the full `ga4Tags` array as `window.__GA4_TAGS__`.
3. **Host Page**: Passes the Intent API body data to `GA4.init(contextData)` which populates the flat context map.
4. **Event Dispatch**: When a host page calls `GA4.trackCheckoutOpened()` etc., the module:
   - Merges base context params with event-specific params
   - For each active tag, filters params by `isActive === true` AND `event === currentEventName`
   - Resolves each param's value from context using the `parameter` field as key
   - Omits params whose key is not in context
   - Calls `gtag('event', eventName, filteredParams)` for each active tag

## Components and Interfaces

### 1. GA4 Module (`public/js/ga4.js`)

The module is exposed as `window.GA4` with the following public API:

```javascript
window.GA4 = {
  // Initialization
  init(intentApiBody, ga4Tags),       // Initialize context + store tags config
  getContext(),                         // Return the full context map
  getContextValue(key),                // Retrieve a single context value by key

  // Event Dispatchers (by category)
  // Page load events
  trackCheckoutOpened(params),
  trackBeginCheckout(params),

  // Button click events
  trackPayButtonClicked(params),
  trackCheckPointsClicked(params),

  // Cancel/back events
  trackTransactionCancelled(params),
  trackBackButtonClicked(params),

  // Tab/selection events
  trackPaymentMethodSelected(params),
  trackSelectPaymentMethod(params),

  // Form events
  trackFormFieldFocused(params),
  trackFormFieldError(params),

  // Payment result events
  trackPaymentSuccess(params),
  trackPaymentFailed(params),
  trackPaymentApiError(params),

  // Session events
  trackSessionExpired(params),

  // Additional ENBD-specific events (dispatched generically)
  trackCheckPointsSuccess(params),
  trackCheckPointsFailed(params),
  trackPaymentCancelled(params),
  trackPaymentTimeout(params),
  trackPaymentSessionExpired(params),

  // Generic dispatch (for custom events)
  trackEvent(eventName, params),
};
```

### 2. Internal Architecture

```javascript
// Internal state (module-scoped, not exported)
let _context = {}; // Flat key-value map from Intent API body
let _ga4Tags = []; // Merchant's ga4Tags configuration
let _pageLoadTimestamp = 0; // Set on init
let _checkoutOpenedFired = false; // Prevent duplicate firing

// Core internal functions
function _dispatchEvent(eventName, eventParams) {
	// 1. Merge context base params with eventParams
	// 2. For each active tag in _ga4Tags:
	//    a. Filter tag.parameters where isActive && event === eventName
	//    b. For each matching param, resolve value from _context[param.parameter]
	//    c. Omit params whose key is not in _context
	//    d. Call gtag('event', eventName, filteredPayload)
}

function _filterParamsForTag(tag, eventName, mergedParams) {
	// Returns only params that are active, match event, and have context values
}

function _getTimeOnPage() {
	// Returns seconds since page load
}
```

### 3. Updated EJS Partial (`views/partials/ga4_tracking.ejs`)

**Input**: `ga4Tags` array (from render data)

```ejs
<%
  const activeTags = (Array.isArray(ga4Tags) ? ga4Tags : []).filter(t => t.isActive === true);
%>
<% if (activeTags.length > 0) { %>
<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=<%= activeTags[0].tag %>"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){ dataLayer.push(arguments); }
  gtag('js', new Date());
  <% activeTags.forEach(function(tag) { %>
  gtag('config', '<%= tag.tag %>');
  <% }); %>
</script>
<script>
  window.__GA4_TAGS__ = <%- JSON.stringify(activeTags) %>;
</script>
<% } else { %>
<script>window.__GA4_TAGS__ = [];</script>
<% } %>
```

### 4. Backend Renderers

**Changes to `src/modules/payment/util.js`**:

- Add `ga4Tags: merchantInfo.ga4Tags || []` to render data
- Remove `ga4MeasurementId` from render data
- Pass `ga4Tags` in the merchant object for ENBD template renders

**Changes to `src/modules/payment/acquirers/netauthorize/nonseamless/index.js`**:

- Replace `enableGaMeasurement`, `ga4MeasurementId`, `ga4Properties` with `ga4Tags: merchantInfo.ga4Tags || []` in the merchant object

### 5. Host Page Integration Pattern

Both host pages follow the same pattern:

```html
<!-- In <head> -->
<%- include('partials/ga4_tracking', { ga4Tags: merchant.ga4Tags || [] }) %>

<!-- Before </body> -->
<script src="/js/ga4.js"></script>
<script>
	// Initialize GA4 with intent API body and tags config
	GA4.init({
	  order: <%- JSON.stringify(order) %>,
	  merchant: <%- JSON.stringify({ _id: merchant._id, name: merchant.name, mid: merchant.mid, points_multiplier: merchant.points_multiplier }) %>,
	  payment_page: '<%= viewName %>'
	}, window.__GA4_TAGS__);
</script>
```

## Data Models

### GA4 Context (Client-side flat map)

The context is built from the Intent API body and flattened for direct key lookup:

| Key                    | Source                                | Type   | Default |
| ---------------------- | ------------------------------------- | ------ | ------- |
| `payflow_txn_id`         | `order.trans_id` or `order._id`       | string | `''`    |
| `merchant_order_token` | `order.merchant_order_token`          | string | `''`    |
| `merchant_id`          | `merchant._id`                        | string | `''`    |
| `merchant_name`        | `merchant.name`                       | string | `''`    |
| `payment_page`         | top-level `payment_page`              | string | `''`    |
| `currency`             | `order.currency` or `order.curr_code` | string | `''`    |
| `amount`               | `order.amount`                        | number | `0`     |
| `email`                | `order.email`                         | string | `''`    |
| `phone`                | `order.phone`                         | string | `''`    |
| `customer_email`       | `order.customer_email`                | string | `''`    |
| `customer_mobile`      | `order.customer_mobile`               | string | `''`    |
| `customer_first_name`  | `order.customer_first_name`           | string | `''`    |
| `customer_last_name`   | `order.customer_last_name`            | string | `''`    |
| `billing_address`      | `order.billing_address`               | string | `''`    |
| `billing_city`         | `order.billing_city`                  | string | `''`    |
| `country_code`         | `order.country_code`                  | string | `''`    |
| `mid`                  | `merchant.mid`                        | string | `''`    |
| `points_multiplier`    | `merchant.points_multiplier`          | number | `0`     |
| `page_load_timestamp`  | `Date.now()` at init                  | number | `0`     |
| `trans_id`             | `order.trans_id`                      | string | `''`    |
| `api_key`              | `order.api_key`                       | string | `''`    |
| `pg_cancel_url`        | `order.pg_cancel_url`                 | string | `''`    |

### GA4 Tags Schema (from Merchant model)

```javascript
{
  uuid: String,        // Unique identifier for the tag
  name: String,        // Display name (max 50 chars)
  tag: String,         // Measurement ID e.g. 'G-XXXXXXXXX' (max 30 chars)
  isActive: Boolean,   // Whether this tag is active
  parameters: [{
    uuid: String,      // Unique identifier for the parameter
    name: String,      // Display name (max 100 chars)
    parameter: String, // Context key to look up value (max 100 chars)
    event: String,     // Which event this param applies to (max 100 chars)
    isActive: Boolean  // Whether this parameter is active
  }]
}
```

### Event-Parameter Dispatch Matrix

When `GA4.trackEvent('checkout_opened', { currency: 'AED', value: 100 })` is called:

1. Merge event params with base context → `{ payflow_txn_id: '...', merchant_id: '...', currency: 'AED', value: 100, ... }`
2. For each active tag:
   - Find `tag.parameters` where `isActive === true` AND `event === 'checkout_opened'`
   - For each matching param, lookup `_context[param.parameter]` — include if value exists
   - Call `gtag('event', 'checkout_opened', filteredResult)`

## Correctness Properties

_A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees._

### Property 1: Context initialization round-trip

_For any_ valid Intent API body object containing order and merchant sub-objects, initializing the GA4 context and then retrieving each expected key SHALL return the corresponding value from the original input (with proper aliasing: `order._id` → `payflow_txn_id`, `merchant._id` → `merchant_id`, `merchant.name` → `merchant_name`).

**Validates: Requirements 2.1, 2.2, 2.3, 2.4**

### Property 2: Malformed input safety

_For any_ input value (including null, undefined, non-object types, objects with missing nested fields, and objects with wrong-typed fields), initializing the GA4 context SHALL NOT throw an error AND SHALL populate all context keys with their defined safe defaults (empty strings for text, zero for numbers).

**Validates: Requirements 2.5**

### Property 3: Parameter filtering correctness

_For any_ ga4Tags configuration, event name, and GA4 context state, the filtered event payload SHALL contain exactly those parameters where: (a) the parameter's `isActive` is `true`, (b) the parameter's `event` field equals the dispatched event name, and (c) the parameter's `parameter` key exists in the current context with a defined value. Parameters failing any of these conditions SHALL be excluded.

**Validates: Requirements 3.2, 3.4, 3.5, 5.1**

### Property 4: Active tag selection for script loading

_For any_ ga4Tags array (including empty arrays, all-inactive arrays, and mixed arrays), the set of tags selected for gtag configuration SHALL equal exactly the subset where `isActive === true`, and the measurement ID used for the gtag.js script source SHALL be the `tag` field of the first element in this active subset (ordered by array position).

**Validates: Requirements 4.1, 4.4, 7.2**

### Property 5: Event dispatch routing to active tags only

_For any_ ga4Tags configuration and dispatched event, the event SHALL be dispatched (via gtag) to exactly those tags where `isActive === true`. Tags with `isActive === false` SHALL receive no dispatches.

**Validates: Requirements 4.3, 6.3**

### Property 6: Context merge preserves all fields

_For any_ GA4 context state and event-specific parameter object, the merged payload (before filtering) SHALL contain all keys from both the context and the event-specific params, with event-specific params taking precedence on key conflicts.

**Validates: Requirements 6.2**

### Property 7: Embedded data excludes sensitive fields

_For any_ merchant object passed to the EJS partial, the embedded `ga4Tags` JSON SHALL NOT contain any fields from the merchant object outside of the ga4Tags array itself (specifically: no `password`, `client_private_rsa`, `client_public_rsa`, `payflow_private_rsa`, `payflow_public_rsa`, `aes_salt`, `hash_secret`, or acquirer credentials).

**Validates: Requirements 10.3**

## Error Handling

| Scenario                                                      | Handling Strategy                                                                                               |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `gtag` function unavailable (ad blocker, script load failure) | All dispatch calls check `typeof gtag === 'function'` before invoking. Silent no-op on failure.                 |
| `ga4Tags` is undefined/null on page                           | EJS partial renders `window.__GA4_TAGS__ = []`. Module treats empty array as "no tracking configured."          |
| Intent API body missing/malformed                             | `GA4.init()` applies safe defaults for all fields. No exceptions thrown.                                        |
| Parameter references non-existent context key                 | Parameter is omitted from the event payload. No undefined values sent to gtag.                                  |
| All tags inactive                                             | No gtag.js script loaded, no events dispatched. Module initializes but all dispatches are no-ops.               |
| Network timeout loading gtag.js                               | `async` attribute on script tag means page load is not blocked. gtag will be undefined, triggering silent skip. |
| JSON serialization of ga4Tags fails in EJS                    | Wrap `JSON.stringify` in try/catch in partial; fallback to empty array.                                         |

## Testing Strategy

### Unit Tests (Example-based)

- **Context initialization**: Verify specific known input produces expected context map
- **Default values**: Verify null/undefined input produces all defaults
- **Page load timestamp**: Verify timestamp is set close to `Date.now()`
- **gtag unavailable**: Verify no error when gtag is undefined
- **Event handler existence**: Verify all expected event functions exist on `window.GA4`
- **Duplicate checkout_opened prevention**: Verify second call is a no-op
- **Time on page calculation**: Verify correct seconds calculation

### Property-Based Tests (fast-check)

Property-based tests use [fast-check](https://github.com/dubzzz/fast-check) for JavaScript. Each test runs a minimum of 100 iterations.

- **Property 1** — Context round-trip: Generate random Intent API body structures, init context, verify all keys resolve correctly. Tag: `Feature: ga4-tracking-refactor, Property 1: Context initialization round-trip`
- **Property 2** — Malformed input safety: Generate arbitrary JS values as input, verify no throws and defaults applied. Tag: `Feature: ga4-tracking-refactor, Property 2: Malformed input safety`
- **Property 3** — Parameter filtering: Generate random ga4Tags arrays with mixed active/inactive/event-matching params and random context maps, verify filtered output matches expected subset. Tag: `Feature: ga4-tracking-refactor, Property 3: Parameter filtering correctness`
- **Property 4** — Active tag selection: Generate random ga4Tags arrays, verify selected tags match filter predicate and first active tag is used for script src. Tag: `Feature: ga4-tracking-refactor, Property 4: Active tag selection for script loading`
- **Property 5** — Dispatch routing: Generate random tag configs, mock gtag, verify calls only go to active tags. Tag: `Feature: ga4-tracking-refactor, Property 5: Event dispatch routing to active tags only`
- **Property 6** — Context merge: Generate random context and event params, verify merge contains all keys with correct precedence. Tag: `Feature: ga4-tracking-refactor, Property 6: Context merge preserves all fields`
- **Property 7** — No sensitive data: Generate random merchant-like objects with sensitive fields, verify embedded output excludes them. Tag: `Feature: ga4-tracking-refactor, Property 7: Embedded data excludes sensitive fields`

### Integration Tests

- Backend renderer passes `ga4Tags` to views correctly
- EJS partial renders correct `<script>` tags for various ga4Tags configurations
- End-to-end: page load → context init → event dispatch → gtag called with expected params

### Legacy Code Removal Verification

- Static analysis confirming no GA4 functions remain in `checkout_enbd.js` and `curacao.js`
- Grep-based CI check for legacy function names (`initGA4Context`, `trackEventCuracao`, `filterGA4Params`, etc.)
