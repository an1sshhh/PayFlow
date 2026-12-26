# Implementation Plan: GA4 Analytics Management

## Overview

This implementation plan covers the full-stack GA4 Analytics Management feature, progressing from backend schema and API changes, through the new Angular frontend component, to legacy code removal. Each task builds incrementally on the previous steps, ensuring no orphaned code. The implementation uses TypeScript for the Angular 19 frontend and JavaScript for the Node.js/Express backend.

## Tasks

- [x] 1. Backend schema and API setup
  - [x] 1.1 Update Merchant Mongoose schema with ga4Tags field
    - Open `server/models/merchant.js`
    - Add `ga4Tags` array field with nested schema: uuid (String, required), name (String, required, maxlength: 50), tag (String, required, maxlength: 30), isActive (Boolean, default: true), parameters (Array of objects with uuid, name, parameter, event, isActive)
    - Remove legacy fields: `enableGaMeasurement`, `ga4MeasurementId`, `ga4Properties`
    - _Requirements: 7.1, 7.2, 7.7_

  - [x] 1.2 Implement getGa4Tags controller method
    - Open `server/controllers/merchant_controller.js`
    - Add `getGa4Tags(req, res)` method that retrieves only the `ga4Tags` field for a merchant by ID
    - Return `{ data: { ga4Tags: [...] } }` on success
    - Return 404 with `{ error: "Merchant not found" }` if ID doesn't match
    - _Requirements: 7.3, 7.4_

  - [x] 1.3 Implement updateGa4Tags controller method with validation
    - Open `server/controllers/merchant_controller.js`
    - Add `updateGa4Tags(req, res)` method that validates `req.body.ga4Tags`
    - Validate: max 20 tags, each tag has uuid, name (1-50 chars), tag (matches `^G-[A-Za-z0-9]{1,28}$`), isActive boolean, parameters array (max 30 per tag)
    - Validate each parameter: uuid, name (1-100 chars), parameter (1-100 chars), event (1-100 chars), isActive boolean
    - Use `findByIdAndUpdate` with `$set` and `runValidators: true`
    - Return updated ga4Tags on success, 400 with specific validation errors on failure, 404 if merchant not found
    - _Requirements: 7.5, 7.6_

  - [x] 1.4 Register GET and PUT routes for GA4 tags
    - Open `server/routes/merchant.js`
    - Add `router.get("/ga4-tags/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.getGa4Tags)`
    - Add `router.put("/ga4-tags/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.updateGa4Tags)`
    - _Requirements: 7.3, 7.5_

  - [x] 1.5 Write property tests for backend validation (Properties 10, 11)
    - **Property 10: Backend accepts and persists valid ga4Tags payload**
    - **Property 11: Backend rejects invalid ga4Tags payload without modification**
    - Use fast-check to generate valid and invalid ga4Tags payloads
    - Verify valid payloads persist correctly and invalid payloads return 400 without modifying data
    - **Validates: Requirements 7.5, 7.6**

- [ ] 2. Checkpoint - Backend verification
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Frontend config and interfaces
  - [x] 3.1 Create ga4-events.config.ts with event type definitions
    - Create file at `src/app/merchant/components/edit-merchant/components/analytics/ga4-events.config.ts`
    - Export `Ga4EventType` interface with `label` (string) and `value` (string) fields
    - Export `GA4_EVENT_TYPES` array containing: page_view, purchase, add_to_cart, begin_checkout, login, sign_up, view_item, view_item_list, select_item, add_payment_info, remove_from_cart, search, refund
    - _Requirements: 6.1, 6.3_

  - [x] 3.2 Create AnalyticsComponent scaffold with interfaces
    - Create directory `src/app/merchant/components/edit-merchant/components/analytics/`
    - Create `analytics.component.ts` with standalone component decorator
    - Define `Ga4Tag` and `Ga4Parameter` interfaces
    - Add `@Input() merchantId: string` input property
    - Import required VMS UI components: VmsCardComponent, VmsAccordionComponent, VmsModalComponent, VmsButtonComponent, VmsInputComponent, VmsSelectComponent, VmsSwitchComponent, VmsSpinnerComponent, VmsToastComponent, VmsFieldGroupComponent
    - Add component state properties: ga4Tags array, loading flag, modal visibility flags, form data objects
    - _Requirements: 1.2, 3.1_

- [ ] 4. Frontend component logic
  - [x] 4.1 Implement data loading and API integration
    - Add `ngOnInit` lifecycle hook calling GET endpoint `/merchant/ga4-tags/byid/:id`
    - Implement loading indicator state management (isLoading flag)
    - Handle success: populate ga4Tags array
    - Handle error: set error message for display, allow retry
    - Implement `save()` public method calling PUT endpoint with complete ga4Tags array
    - Handle save success: show success toast (3s), reload data
    - Handle save error: show error toast (3s), retain local state
    - Handle save timeout (30s): cancel loading, re-enable Save, show timeout toast
    - Disable Save button during save operation
    - _Requirements: 1.4, 1.5, 1.6, 8.1, 8.2, 8.3, 8.4, 8.5_

  - [x] 4.2 Implement tag CRUD operations
    - Implement `openAddTagModal()`, `closeAddTagModal()`, `saveTag()` methods
    - Generate uuid via `crypto.randomUUID()` on tag creation
    - Implement tag validation: name (1-50 chars required), tag ID (matches `^G-[A-Za-z0-9]{1,28}$` required)
    - Implement `openDeleteTagModal(index)`, `confirmDeleteTag()`, `cancelDeleteTag()` methods
    - Implement tag active/inactive toggle with API persistence and rollback on failure
    - Sanitize tag name and tag ID inputs by stripping HTML tags before storage
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 4.1, 4.2, 4.3, 4.4, 4.5_

  - [x] 4.3 Implement parameter CRUD operations
    - Implement `openAddParameterModal(tagIndex)`, `closeParameterModal()`, `saveParameter()` methods
    - Generate uuid via `crypto.randomUUID()` on parameter creation
    - Implement parameter validation: name (1-100 chars required), parameter key (1-100 chars required), event (required selection)
    - Populate event dropdown from `GA4_EVENT_TYPES` config array
    - Implement `openEditParameterModal(tagIndex, paramIndex)` pre-populating modal with existing values
    - Implement `openViewParameterModal(tagIndex, paramIndex)` displaying read-only fields
    - Implement `openDeleteParameterModal(tagIndex, paramIndex)`, `confirmDeleteParameter()`, `cancelDeleteParameter()` methods
    - Sanitize parameter name and parameter key inputs by stripping HTML tags
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 5.12, 5.13, 6.2_

  - [ ] 4.4 Write property tests for tag validation (Properties 1, 2)
    - **Property 1: Valid tag creation preserves data**
    - **Property 2: Invalid tag input is rejected**
    - Use fast-check to generate valid tag names (1-50 chars) and valid/invalid Google Tag IDs
    - Verify valid inputs create tags with exact values and increment array length
    - Verify invalid inputs return errors and leave array unchanged
    - **Validates: Requirements 2.3, 2.4, 2.5, 2.6**

  - [ ] 4.5 Write property tests for parameter validation (Properties 5, 6)
    - **Property 5: Valid parameter creation preserves data**
    - **Property 6: Invalid parameter input is rejected**
    - Use fast-check to generate valid/invalid parameter names, keys, and events
    - Verify valid inputs add parameters with exact field values and increment array length
    - Verify invalid inputs return errors with specific field indication and leave array unchanged
    - **Validates: Requirements 5.5, 5.11, 5.12, 5.13**

  - [ ] 4.6 Write property tests for deletion operations (Properties 4, 8)
    - **Property 4: Tag deletion removes tag and all parameters**
    - **Property 8: Parameter deletion removes only the target parameter**
    - Use fast-check to generate ga4Tags arrays and arbitrary deletion indices
    - Verify tag deletion removes the tag and all its parameters, decreasing length by one
    - Verify parameter deletion removes only the target parameter, leaving others unchanged
    - **Validates: Requirements 4.3, 5.9**

- [ ] 5. Frontend template and UI
  - [x] 5.1 Create analytics.component.html with tag accordion layout
    - Create template file at `src/app/merchant/components/edit-merchant/components/analytics/analytics.component.html`
    - Add loading spinner shown when isLoading is true
    - Add error message display with retry button when load fails
    - Add empty state message when ga4Tags array is empty
    - Add "Add New Tag" button at the top
    - Render each tag as a `vms-accordion` element allowing multiple accordions open simultaneously
    - In collapsed header: display tag name (up to 50 chars), Google Tag ID, active/inactive toggle switch, delete button
    - In expanded content: display parameters table with columns (Name, Parameter, Event, Active Status, Actions) and "Add Parameter" button
    - Show empty-state message within expanded accordion if tag has no parameters
    - _Requirements: 1.2, 1.5, 1.6, 2.1, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.1, 5.1, 5.2, 5.3_

  - [x] 5.2 Create Add/Edit Tag modal template
    - Add modal with tag name input (maxlength 50), Google Tag ID input (maxlength 30), Save and Cancel buttons
    - Display inline validation errors adjacent to fields
    - Retain entered data on API failure
    - _Requirements: 2.2, 2.4, 2.5, 2.6, 2.7, 2.8_

  - [x] 5.3 Create Add/Edit/View Parameter modal template
    - Add modal with name input (maxlength 100), parameter key input (maxlength 100), event dropdown (from config), isActive toggle (default: active), Save and Cancel buttons
    - Add modal with name input (maxlength 100), parameter key input (maxlength 100), event dropdown (from config), isActive toggle (default: active), Save and Cancel buttons
    - Display inline validation errors adjacent to each field
    - Support edit mode (pre-populated fields) and view mode (read-only fields)
    - Disable event dropdown with placeholder when config is empty or invalid
    - Retain entered data on API failure
    - _Requirements: 5.4, 5.5, 5.6, 5.7, 5.10, 5.11, 5.12, 5.13, 6.2, 6.5_

  - [x] 5.4 Create Delete confirmation modal template
    - Add confirmation modal displaying the tag/parameter name being deleted
    - Include Confirm and Cancel buttons
    - Close modal and retain data on cancel
    - _Requirements: 4.2, 4.4, 5.8_

  - [ ] 5.5 Write property tests for rendering and config (Properties 3, 7, 9)
    - **Property 3: Tag rendering displays all required information**
    - **Property 7: Parameter data round-trip (edit/view displays stored values)**
    - **Property 9: Event dropdown populated from config in source order**
    - Use fast-check to generate arbitrary ga4Tags arrays (0-20 tags) and verify rendering
    - Verify edit/view modals display exact stored values for any valid parameter
    - Verify event dropdown renders config entries in source order without additions or omissions
    - **Validates: Requirements 3.1, 3.2, 3.3, 5.7, 5.10, 6.2**

- [ ] 6. Checkpoint - Frontend component verification
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Tab integration and wiring
  - [x] 7.1 Register Analytics tab in EditMerchantComponent
    - Open `src/app/merchant/components/edit-merchant/edit-merchant.component.ts`
    - Add `{ label: 'ANALYTICS', id: 10 }` to `merchantTabs` array after NOTIFICATIONS
    - Import `AnalyticsComponent` in the component imports
    - Add `@ViewChild('appAnalytics')` reference to AnalyticsComponent
    - Add `case 9:` in `onSave()` switch calling `analyticsComponent.save()`
    - _Requirements: 1.1_

  - [x] 7.2 Add Analytics tab template block in EditMerchantComponent HTML
    - Open `src/app/merchant/components/edit-merchant/edit-merchant.component.html`
    - Add `*ngIf="activeTabIndex === 9"` (or equivalent conditional) block rendering `<app-analytics [merchantId]="merchantId" #appAnalytics></app-analytics>`
    - _Requirements: 1.1, 1.2_

- [x] 8. Legacy code removal
  - [x] 8.1 Remove GA4 HTML blocks from other-settings.component.html
    - Open `src/app/merchant/components/edit-merchant/components/other-settings/other-settings.component.html`
    - Remove all commented-out GA4 HTML blocks: "GA4 Analytics Settings" section, "GA4 Property Manager" section, "Add GA4 Tag Modal", "Delete GA4 Tag Confirmation Modal", "Add GA4 Property Modal", "Delete GA4 Property Confirmation Modal"
    - _Requirements: 9.1_

  - [x] 8.2 Remove GA4 TypeScript members from other-settings.component.ts
    - Open `src/app/merchant/components/edit-merchant/components/other-settings/other-settings.component.ts`
    - Remove properties: isAddGaTagModal, isDeleteGaTagModal, newGaTagValue, newGaTagLabel, deleteGaTagIndex, isAddGaPropertyModal, isDeleteGaPropertyModal, newGaPropertyName, newGaPropertyParam, deleteGaPropertyIndex
    - Remove methods: openAddGaTagModal, closeAddGaTagModal, saveGaTag, openDeleteGaTagModal, closeDeleteGaTagModal, confirmDeleteGaTag, openAddGaPropertyModal, closeAddGaPropertyModal, saveGaProperty, openDeleteGaPropertyModal, closeDeleteGaPropertyModal, confirmDeleteGaProperty
    - _Requirements: 9.2_

  - [x] 8.3 Remove GA4 fields from Customer interface and initialization
    - Remove `enableGaMeasurement`, `ga4MeasurementId`, `ga4Properties` from the Customer interface definition
    - Remove those fields from the customer object initialization
    - Remove GA4 normalization logic from `loadMerchantOtherDetails()` method
    - Remove GA4 fields from the save payload in the Other Settings save operation
    - _Requirements: 9.3, 9.4_

  - [x] 8.4 Verify clean compilation after legacy removal
    - Run TypeScript compilation to confirm no errors or warnings related to removed GA4 references
    - Ensure Other Settings component functions correctly without the removed code
    - _Requirements: 9.5_

- [ ] 9. Final checkpoint - Full integration verification
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- The implementation uses the existing VMS UI component library (VmsAccordion, VmsModal, VmsCard, etc.)
- Backend follows existing patterns from `updateTxnEmailNotifications` controller
- Tag and parameter UUIDs are generated client-side via `crypto.randomUUID()`
- All user inputs are XSS-sanitized by stripping HTML tags before storage

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "3.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "3.2"] },
    { "id": 2, "tasks": ["1.4", "4.1"] },
    { "id": 3, "tasks": ["1.5", "4.2", "4.3"] },
    { "id": 4, "tasks": ["4.4", "4.5", "4.6", "5.1"] },
    { "id": 5, "tasks": ["5.2", "5.3", "5.4"] },
    { "id": 6, "tasks": ["5.5", "7.1"] },
    { "id": 7, "tasks": ["7.2"] },
    { "id": 8, "tasks": ["8.1", "8.2"] },
    { "id": 9, "tasks": ["8.3"] },
    { "id": 10, "tasks": ["8.4"] }
  ]
}
```
