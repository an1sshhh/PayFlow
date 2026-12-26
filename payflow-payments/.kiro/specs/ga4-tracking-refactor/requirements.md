# Requirements Document

## Introduction

This document specifies the requirements for a complete refactor of the GA4 (Google Analytics 4) tracking system in the PayFlow Host Page application. The current implementation uses three separate schema fields (`ga4MeasurementId`, `enableGaMeasurement`, `ga4Properties`) and duplicates tracking code inline across multiple page-specific JavaScript files (`checkout_enbd.js`, `curacao.js`). The refactored system consolidates tracking configuration into a unified `ga4Tags` array on the Merchant model and centralizes all client-side GA4 logic into a single shared JavaScript module. Each GA4 tag and each individual parameter within a tag can be independently deactivated by the merchant from the dashboard, halting tracking immediately without code changes.

## Glossary

- **GA4_Module**: The single common client-side JavaScript file (`public/js/ga4_tracking.js`) that contains all GA4 initialization, context management, parameter filtering, and event dispatch logic. All host pages import this one file instead of inlining tracking code.
- **GA4_Tag**: A single GA4 measurement configuration entry within the `ga4Tags` array on the Merchant model. Each tag contains a measurement ID (e.g., `G-XXXXXXX`), an `isActive` flag, a display name, a UUID, and an array of Parameter entries.
- **Parameter**: A tracking parameter entry within a GA4_Tag's `parameters` array. Each parameter specifies a key name, an associated event type, and its own `isActive` flag for independent deactivation.
- **Intent_API_Context**: The body data provided by the Intent API when `hostpage_curacao` or `seamless_enbd` pages are opened. This data includes order details (transaction ID, amount, currency, merchant order token) and merchant details (ID, name) that are stored in a GA4 context object for use during event tracking.
- **Event_Handler**: A function within the GA4_Module responsible for dispatching a specific category of GA4 event (e.g., page_load, button_click, cancel, tab_click).
- **Host_Page**: A payment page rendered by the PayFlow system. Currently `hostpage_curacao` and `seamless_enbd` are the two primary host pages that use GA4 tracking.
- **Merchant_Model**: The Mongoose schema/model representing a merchant in the database, which includes the `ga4Tags` configuration array.
- **Tag_Script_Loader**: The EJS partial (or equivalent mechanism) responsible for injecting the Google gtag.js script tag and configuring each active measurement ID into the page's `<head>`.

## Requirements

### Requirement 1: Unified GA4 Tags Schema

**User Story:** As a system administrator, I want the merchant model to use a single `ga4Tags` array instead of three separate fields, so that GA4 configuration is consolidated and manageable from one location.

#### Acceptance Criteria

1. THE Merchant_Model SHALL store GA4 configuration in a single `ga4Tags` array field where each entry contains: uuid (String, required), name (String, required, max 50 chars), tag (String, required, max 30 chars, representing the measurement ID), isActive (Boolean, default true), and a parameters sub-array
2. THE Merchant_Model SHALL store each Parameter within a GA4_Tag's parameters array containing: uuid (String, required), name (String, required, max 100 chars), parameter (String, required, max 100 chars), event (String, required, max 100 chars), and isActive (Boolean, default true)
3. WHEN the GA4 tracking refactor is deployed, THE Merchant_Model SHALL no longer reference the legacy fields `ga4MeasurementId`, `enableGaMeasurement`, or `ga4Properties` for tracking purposes

### Requirement 2: Single Common GA4 Module

**User Story:** As a developer, I want all GA4 tracking utilities centralized in one shared JavaScript file, so that I avoid code duplication and can maintain tracking logic in a single location.

#### Acceptance Criteria

1. THE GA4_Module SHALL export all GA4 utility functions including context initialization, event dispatching, parameter filtering, and time tracking from a single file at `public/js/ga4_tracking.js`
2. THE GA4_Module SHALL be the only client-side file containing GA4 tracking logic; host page JavaScript files (`checkout_enbd.js`, `curacao.js`) SHALL NOT contain inlined GA4 tracking code
3. WHEN a Host_Page includes GA4 tracking, THE Host_Page SHALL load the GA4_Module via a single `<script>` tag reference rather than duplicating any tracking logic inline

### Requirement 3: Intent API Context Storage

**User Story:** As a developer, I want the Intent API body data to be stored in a GA4 context when payment pages open, so that all subsequent tracking events have access to transaction and merchant details.

#### Acceptance Criteria

1. WHEN `hostpage_curacao` or `seamless_enbd` pages open, THE GA4_Module SHALL receive the Intent_API_Context data containing order details (trans_id, amount, currency, merchant_order_token) and merchant details (\_id, name)
2. THE GA4_Module SHALL store the Intent_API_Context data in an internal context object accessible by all Event_Handlers
3. WHEN an event is dispatched, THE GA4_Module SHALL automatically merge the stored Intent_API_Context fields (payflow_txn_id, merchant_order_token, merchant_id, merchant_name, payment_page) into the event parameters

### Requirement 4: GA4 Tag Script Loading

**User Story:** As a developer, I want the gtag.js script to be loaded and configured based on the merchant's active GA4 tags, so that analytics data flows to the correct measurement properties.

#### Acceptance Criteria

1. WHEN a Host_Page renders, THE Tag_Script_Loader SHALL load the Google gtag.js script using the first active GA4_Tag's measurement ID as the script source parameter
2. WHEN a Host_Page renders, THE Tag_Script_Loader SHALL call `gtag('config', ...)` for each GA4_Tag in the merchant's `ga4Tags` array that has `isActive: true`
3. IF a merchant has zero GA4_Tags with `isActive: true`, THEN THE Tag_Script_Loader SHALL not load the gtag.js script at all and SHALL not render any GA4-related script elements

### Requirement 5: Per-Tag Deactivation

**User Story:** As a merchant administrator, I want to deactivate an individual GA4 tag from the dashboard, so that all tracking to that measurement ID stops immediately without requiring a code deployment.

#### Acceptance Criteria

1. WHEN a GA4_Tag has `isActive: false`, THE GA4_Module SHALL exclude that tag entirely from script loading and event dispatching
2. WHEN a GA4_Tag has `isActive: false`, THE Tag_Script_Loader SHALL NOT call `gtag('config', ...)` for that tag's measurement ID
3. WHEN all GA4_Tags on a merchant have `isActive: false`, THE GA4_Module SHALL not dispatch any GA4 events for that merchant's pages

### Requirement 6: Per-Parameter Deactivation

**User Story:** As a merchant administrator, I want to deactivate individual tracking parameters within a GA4 tag, so that I can control exactly which data points are sent to Google Analytics without affecting other parameters.

#### Acceptance Criteria

1. WHEN a Parameter has `isActive: false`, THE GA4_Module SHALL exclude that parameter's key-value pair from the event payload sent to `gtag('event', ...)`
2. WHEN a Parameter has `isActive: true`, THE GA4_Module SHALL include that parameter's key-value pair in the event payload only if the parameter's event type matches the event being dispatched
3. WHEN all Parameters within a GA4_Tag have `isActive: false` for a given event type, THE GA4_Module SHALL dispatch the event with no custom parameters (only the base gtag call with event name)

### Requirement 7: Event-Specific Parameter Matching

**User Story:** As a merchant administrator, I want parameters to only be included in the specific event types they are configured for, so that I have fine-grained control over which data accompanies which event.

#### Acceptance Criteria

1. WHEN an event is dispatched, THE GA4_Module SHALL filter the merchant's parameters to include only those whose `event` field matches the event name being dispatched
2. WHEN a Parameter's `event` field does not match the current event name, THE GA4_Module SHALL exclude that parameter regardless of its `isActive` status
3. THE GA4_Module SHALL match parameter event values against event names using exact string comparison

### Requirement 8: Event Handlers by Action Type

**User Story:** As a developer, I want separate handler functions for each GA4 event type (page_load, button_click, cancel, tab_click, etc.), so that each event can be triggered with appropriate context from different user interactions.

#### Acceptance Criteria

1. THE GA4_Module SHALL provide distinct handler functions for at least the following event categories: page_load (checkout opened), button_click (pay button clicked), cancel (transaction cancelled), tab_click (payment method selected), form_focus (form field focused), form_error (form field error), payment_submitted, payment_success, payment_failed, and session_expired
2. WHEN an Event_Handler is invoked, THE GA4_Module SHALL construct the event payload by combining the stored Intent_API_Context with event-specific parameters and then filtering against the merchant's active parameter configuration
3. IF the gtag function is not available on the page (script blocked or failed to load), THEN THE GA4_Module SHALL silently skip event dispatch without throwing errors or affecting page functionality

### Requirement 9: Backend GA4 Tags Data Delivery

**User Story:** As a developer, I want the backend to pass the merchant's `ga4Tags` configuration to the frontend when rendering host pages, so that the client-side module can filter parameters and load appropriate tags.

#### Acceptance Criteria

1. WHEN rendering a Host_Page, THE backend SHALL include the merchant's `ga4Tags` array in the data passed to the view template
2. THE backend SHALL pass the complete `ga4Tags` array (including all tags and their parameters with `isActive` flags) to the client-side via a serialized JavaScript context object (e.g., `window.__PAYMENT_CONTEXT__`)
3. THE backend SHALL NOT filter or modify the `ga4Tags` data before passing it to the frontend; all filtering logic based on `isActive` flags SHALL be handled by the GA4_Module on the client side

### Requirement 10: Legacy Code Removal

**User Story:** As a developer, I want all legacy GA4 tracking code removed from page-specific JavaScript files, so that there is a single source of truth for GA4 tracking and no conflicting implementations.

#### Acceptance Criteria

1. WHEN the refactor is complete, THE `checkout_enbd.js` file SHALL NOT contain any GA4 context variables, event constants, `initGA4Context`, `trackEvent`, or event-specific tracking functions
2. WHEN the refactor is complete, THE `curacao.js` file SHALL NOT contain any GA4 context variables, event constants, `initGA4ContextCuracao`, `trackEventCuracao`, `filterGA4Params`, or event-specific tracking functions with the "Curacao" suffix
3. WHEN the refactor is complete, THE backend SHALL NOT pass `enableGaMeasurement`, the old `ga4MeasurementId` (from env variable), or `ga4Properties` as separate fields to view templates; all GA4 data SHALL come from the `ga4Tags` field on the Merchant_Model
