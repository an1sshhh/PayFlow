# Design Document: GA4 Analytics Management

## Overview

This feature adds a dedicated Analytics tab to the merchant edit panel in the VMS Admin application. It replaces the existing commented-out GA4 code in Other Settings with a full-stack implementation comprising:

- A new Angular 19 standalone component (`AnalyticsComponent`) rendered as a tab at index 9 (after Notifications)
- An accordion-based UI for managing multiple GA4 tags per merchant, each with its own parameter table
- CRUD modals for tag and parameter management with validation
- Backend REST API endpoints (GET/PUT) in the existing `merchant.js` routes
- A consolidated `ga4Tags` field on the Mongoose merchant schema replacing the legacy `ga4MeasurementId`, `ga4Properties`, and `enableGaMeasurement` fields

The design follows existing patterns established by the Notifications tab and the `updateTxnEmailNotifications` controller as references for similar tab-scoped data management.

## Architecture

```mermaid
graph TB
    subgraph Frontend [Angular 19 Frontend]
        EditMerchant[EditMerchantComponent]
        AnalyticsTab[AnalyticsComponent]
        TagAccordion[Tag Accordion UI]
        ParamTable[Parameters Table]
        TagModal[Add/Edit Tag Modal]
        ParamModal[Add/Edit/View Parameter Modal]
        DeleteModal[Delete Confirmation Modal]
        ConfigTS[ga4-events.config.ts]
    end

    subgraph Backend [Node.js/Express Backend]
        MerchantRoutes[merchant.js routes]
        MerchantCtrl[merchant_controller.js]
        MerchantModel[Merchant Mongoose Model]
        MongoDB[(MongoDB)]
    end

    EditMerchant -->|Tab Index 9| AnalyticsTab
    AnalyticsTab --> TagAccordion
    TagAccordion --> ParamTable
    AnalyticsTab --> TagModal
    AnalyticsTab --> ParamModal
    AnalyticsTab --> DeleteModal
    ParamModal --> ConfigTS

    AnalyticsTab -->|GET /merchant/ga4-tags/byid/:id| MerchantRoutes
    AnalyticsTab -->|PUT /merchant/ga4-tags/byid/:id| MerchantRoutes
    MerchantRoutes --> MerchantCtrl
    MerchantCtrl --> MerchantModel
    MerchantModel --> MongoDB
```

### Key Architectural Decisions

1. **Single PUT endpoint (not individual CRUD endpoints)**: The entire `ga4Tags` array is sent on save, matching the existing pattern where tabs manage local state and persist via a single save action. This simplifies the API and avoids partial-update race conditions.

2. **Tab-level save button**: The existing `EditMerchantComponent.onSave()` switch will delegate to `AnalyticsComponent.save()` at the new tab index, consistent with other tabs.

3. **Standalone component with content projection**: The accordion uses the existing `VmsAccordionComponent` with `[accordion-header]` and `[accordion-content]` content projection slots.

4. **Config-driven event types**: Event types live in a dedicated TypeScript config file so they can be extended without modifying component logic.

## Components and Interfaces

### Frontend Components

#### 1. AnalyticsComponent (New)

**Path:** `src/app/merchant/components/edit-merchant/components/analytics/analytics.component.ts`

**Responsibilities:**
- Load GA4 tags on init via `GET /merchant/ga4-tags/byid/:id`
- Render tag list as accordions using `VmsAccordionComponent`
- Manage modal state for Add/Edit/Delete operations
- Validate tag and parameter inputs
- Persist changes via `PUT /merchant/ga4-tags/byid/:id`
- Expose `save()` method called by parent `EditMerchantComponent`

**Inputs:**
- `@Input() merchantId: string` — the merchant ID passed from parent

**Key Properties:**
```typescript
interface Ga4Tag {
  uuid: string;
  name: string;
  tag: string;
  isActive: boolean;
  parameters: Ga4Parameter[];
}

interface Ga4Parameter {
  uuid: string;
  name: string;
  parameter: string;
  event: string;
  isActive: boolean;
}
```

**Imports (standalone):**
- `CommonModule`, `FormsModule`
- `VmsCardComponent`, `VmsAccordionComponent`, `VmsModalComponent`
- `VmsButtonComponent`, `VmsInputComponent`, `VmsSelectComponent`
- `VmsSwitchComponent`, `VmsSpinnerComponent`, `VmsToastComponent`
- `VmsFieldGroupComponent`

#### 2. Event Type Config File (New)

**Path:** `src/app/merchant/components/edit-merchant/components/analytics/ga4-events.config.ts`

```typescript
export interface Ga4EventType {
  label: string;   // max 60 characters
  value: string;   // max 40 characters, lowercase alphanumeric + underscores
}

export const GA4_EVENT_TYPES: Ga4EventType[] = [
  { label: 'Page View', value: 'page_view' },
  { label: 'Purchase', value: 'purchase' },
  { label: 'Add to Cart', value: 'add_to_cart' },
  { label: 'Begin Checkout', value: 'begin_checkout' },
  { label: 'Login', value: 'login' },
  { label: 'Sign Up', value: 'sign_up' },
  { label: 'View Item', value: 'view_item' },
  { label: 'View Item List', value: 'view_item_list' },
  { label: 'Select Item', value: 'select_item' },
  { label: 'Add Payment Info', value: 'add_payment_info' },
  { label: 'Remove from Cart', value: 'remove_from_cart' },
  { label: 'Search', value: 'search' },
  { label: 'Refund', value: 'refund' },
];
```

#### 3. EditMerchantComponent (Modified)

**Changes:**
- Add `{ label: 'ANALYTICS', id: 10 }` to `merchantTabs` array after NOTIFICATIONS
- Add `activeTabIndex === 9` template block rendering `<app-analytics>`
- Add `@ViewChild('appAnalytics')` reference
- Add `case 9:` in `onSave()` calling `analyticsComponent.save()`
- Import `AnalyticsComponent`

#### 4. OtherSettingsComponent (Modified)

**Changes:**
- Remove all GA4-related properties and methods listed in Requirement 9
- Remove `enableGaMeasurement`, `ga4MeasurementId`, `ga4Properties` from `Customer` interface and initialization
- Remove GA4 normalization logic from `loadMerchantOtherDetails()`
- Remove GA4 fields from save payload

### Backend Components

#### 5. Merchant Controller — New Methods

**File:** `server/controllers/merchant_controller.js`

**`getGa4Tags(req, res)`:**
- Retrieves `ga4Tags` field for merchant by ID
- Returns `{ data: { ga4Tags: [...] } }`
- Returns 404 if merchant not found

**`updateGa4Tags(req, res)`:**
- Validates `req.body.ga4Tags` array
- Validates each tag: uuid required, name (1-50 chars), tag (matches `G-[A-Za-z0-9]{1,28}`), isActive boolean, parameters array (max 30)
- Validates each parameter: uuid required, name (1-100 chars), parameter (1-100 chars), event (1-100 chars), isActive boolean
- Validates ga4Tags array max 20 elements
- Uses `findByIdAndUpdate` with `$set` and `runValidators: true`
- Returns updated `ga4Tags` on success
- Returns 400 with specific validation errors on failure
- Returns 404 if merchant not found

#### 6. Merchant Routes (Modified)

**File:** `server/routes/merchant.js`

```javascript
// GA4 Analytics tags
router.get("/ga4-tags/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.getGa4Tags);
router.put("/ga4-tags/byid/:id", verifyToken, resEncrypt, reqDecrypt, merchant_controller.updateGa4Tags);
```

#### 7. Merchant Model (Modified)

**File:** `server/models/merchant.js`

- Remove: `enableGaMeasurement`, `ga4MeasurementId`, `ga4Properties` fields
- Add: `ga4Tags` field (see Data Models section)

## Data Models

### MongoDB Schema — `ga4Tags` Field

```javascript
ga4Tags: [{
  uuid: { type: String, required: true },
  name: { type: String, required: true, maxlength: 50 },
  tag: { type: String, required: true, maxlength: 30 },
  isActive: { type: Boolean, default: true },
  parameters: [{
    uuid: { type: String, required: true },
    name: { type: String, required: true, maxlength: 100 },
    parameter: { type: String, required: true, maxlength: 100 },
    event: { type: String, required: true, maxlength: 100 },
    isActive: { type: Boolean, default: true }
  }]
}]
```

**Constraints:**
- Maximum 20 tags per merchant (`ga4Tags.length <= 20`)
- Maximum 30 parameters per tag (`parameters.length <= 30`)
- Tag `uuid`: generated client-side via `crypto.randomUUID()`
- Parameter `uuid`: generated client-side via `crypto.randomUUID()`
- Tag `tag` field: must match pattern `^G-[A-Za-z0-9]{1,28}$`
- Tag `name`: 1-50 characters
- Parameter `name`: 1-100 characters
- Parameter `parameter`: 1-100 characters
- Parameter `event`: 1-100 characters

### Frontend TypeScript Interfaces

```typescript
// analytics.component.ts
export interface Ga4Tag {
  uuid: string;
  name: string;
  tag: string;
  isActive: boolean;
  parameters: Ga4Parameter[];
}

export interface Ga4Parameter {
  uuid: string;
  name: string;
  parameter: string;
  event: string;
  isActive: boolean;
}
```

### API Request/Response Models

**GET `/merchant/ga4-tags/byid/:id`**

Response (success):
```json
{
  "data": {
    "ga4Tags": [
      {
        "uuid": "a1b2c3...",
        "name": "Website Tracking",
        "tag": "G-ABC123XYZ",
        "isActive": true,
        "parameters": [
          {
            "uuid": "d4e5f6...",
            "name": "Page View Event",
            "parameter": "page_title",
            "event": "page_view",
            "isActive": true
          }
        ]
      }
    ]
  }
}
```

**PUT `/merchant/ga4-tags/byid/:id`**

Request body:
```json
{
  "ga4Tags": [
    {
      "uuid": "a1b2c3...",
      "name": "Website Tracking",
      "tag": "G-ABC123XYZ",
      "isActive": true,
      "parameters": [...]
    }
  ]
}
```

Response (success):
```json
{
  "data": { "ga4Tags": [...] },
  "message": "GA4 tags updated successfully"
}
```

Response (validation error):
```json
{
  "error": "Tag name must be between 1 and 50 characters",
  "status": 400
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Valid tag creation preserves data

*For any* valid tag name (1-50 non-empty characters) and valid Google Tag ID (matching `G-[A-Za-z0-9]{1,28}`), adding the tag to the ga4Tags array should result in the array containing a new entry with that exact name and tag value, and the array length should increase by one.

**Validates: Requirements 2.3**

### Property 2: Invalid tag input is rejected

*For any* tag name that is empty or exceeds 50 characters, OR any Google Tag ID that does not match the pattern `G-[A-Za-z0-9]{1,28}` (including empty strings), the validation function should return an error and the ga4Tags array should remain unchanged.

**Validates: Requirements 2.4, 2.5, 2.6**

### Property 3: Tag rendering displays all required information

*For any* ga4Tags array of length 0-20, each tag should render as an accordion displaying its name (truncated to 50 chars), its Google Tag ID, and an active/inactive toggle in the collapsed header, and a parameters table with an "Add Parameter" button in the expanded content.

**Validates: Requirements 3.1, 3.2, 3.3**

### Property 4: Tag deletion removes tag and all parameters

*For any* ga4Tags array containing at least one tag, deleting a tag at any index should result in the tag and all its associated parameters being removed from the array, and the array length decreasing by one.

**Validates: Requirements 4.3**

### Property 5: Valid parameter creation preserves data

*For any* valid parameter name (1-100 characters), valid parameter key (1-100 characters), and a valid event selection from the config, adding the parameter to a tag's parameters array should result in the array containing a new entry with those exact field values, and the parameters array length should increase by one.

**Validates: Requirements 5.5**

### Property 6: Invalid parameter input is rejected

*For any* parameter submission where the name is empty or exceeds 100 characters, OR the parameter key is empty or exceeds 100 characters, OR the event dropdown has no selection, the validation function should return an error indicating the specific invalid field, and the parameters array should remain unchanged.

**Validates: Requirements 5.11, 5.12, 5.13**

### Property 7: Parameter data round-trip (edit/view displays stored values)

*For any* stored parameter with arbitrary valid field values (name, parameter key, event, isActive), opening the edit or view modal for that parameter should display all field values exactly as stored.

**Validates: Requirements 5.7, 5.10**

### Property 8: Parameter deletion removes only the target parameter

*For any* tag with at least one parameter, deleting a parameter at any index should remove only that parameter, leave all other parameters unchanged, and decrease the parameters array length by one.

**Validates: Requirements 5.9**

### Property 9: Event dropdown populated from config in source order

*For any* configuration array of event types (with valid label/value pairs), the event dropdown should render exactly those entries in the same order as defined in the source array, with no additions, omissions, or reordering.

**Validates: Requirements 6.2**

### Property 10: Backend accepts and persists valid ga4Tags payload

*For any* well-formed ga4Tags array (0-20 tags, each with 0-30 parameters, all fields within character limits, tag IDs matching the required format), a PUT request should succeed, persist the data, and a subsequent GET should return the same data.

**Validates: Requirements 7.5**

### Property 11: Backend rejects invalid ga4Tags payload without modification

*For any* ga4Tags payload that violates schema constraints (missing required fields, exceeding character limits, exceeding max array sizes, invalid tag ID format), the PUT request should return a 400 error with a descriptive message, and the existing stored data should remain unchanged.

**Validates: Requirements 7.6**

## Error Handling

### Frontend Error Scenarios

| Scenario | Handling |
|----------|----------|
| GET load fails | Display error message in tab area, allow retry |
| PUT save fails | Show error toast (3s), retain local state for retry |
| PUT timeout (30s) | Cancel loading, re-enable Save, show timeout toast |
| Toggle status change fails | Revert toggle to previous state, show error toast |
| Delete tag fails | Retain tag in list, close modal, show error toast |
| Validation error (tag/param) | Show inline error adjacent to field, block submission |
| Config file empty/invalid | Disable event dropdown with placeholder text |

### Backend Error Scenarios

| Scenario | HTTP Status | Response |
|----------|------------|----------|
| Invalid merchant ID | 404 | `{ error: "Merchant not found" }` |
| Missing required fields | 400 | `{ error: "Field X is required" }` |
| Exceeds max tag count (20) | 400 | `{ error: "Maximum 20 tags allowed" }` |
| Exceeds max param count (30) | 400 | `{ error: "Maximum 30 parameters per tag" }` |
| Invalid tag ID format | 400 | `{ error: "Tag ID must match format G-XXXXXXXXXX" }` |
| Field exceeds character limit | 400 | `{ error: "Field X exceeds maximum length" }` |
| Internal server error | 500 | `{ error: "Internal server error" }` |

### XSS Prevention

All user inputs (tag name, tag ID, parameter name, parameter key) are sanitized by stripping HTML tags using `.replace(/<[^>]*>/g, '')` before storage, matching the existing pattern in `OtherSettingsComponent`.

## Testing Strategy

### Unit Tests (Example-based)

- Tab renders at correct index (after Notifications)
- Modal opens/closes on button click
- Empty state displays when no tags exist
- Cancel button discards entered data
- Loading indicator appears during API calls
- Save button is disabled during save operation
- Toast notifications appear and auto-dismiss after 3 seconds
- Legacy code removal compiles cleanly

### Property-Based Tests

**Library:** [fast-check](https://github.com/dubzzz/fast-check) (TypeScript PBT library)

**Configuration:** Minimum 100 iterations per property test.

Each property test references its design document property:

| Test | Property | Tag |
|------|----------|-----|
| Valid tag creation | Property 1 | `Feature: ga4-analytics-management, Property 1: Valid tag creation preserves data` |
| Invalid tag rejection | Property 2 | `Feature: ga4-analytics-management, Property 2: Invalid tag input is rejected` |
| Tag rendering | Property 3 | `Feature: ga4-analytics-management, Property 3: Tag rendering displays all required information` |
| Tag deletion | Property 4 | `Feature: ga4-analytics-management, Property 4: Tag deletion removes tag and all parameters` |
| Valid parameter creation | Property 5 | `Feature: ga4-analytics-management, Property 5: Valid parameter creation preserves data` |
| Invalid parameter rejection | Property 6 | `Feature: ga4-analytics-management, Property 6: Invalid parameter input is rejected` |
| Parameter data round-trip | Property 7 | `Feature: ga4-analytics-management, Property 7: Parameter data round-trip` |
| Parameter deletion | Property 8 | `Feature: ga4-analytics-management, Property 8: Parameter deletion removes only target` |
| Event dropdown config order | Property 9 | `Feature: ga4-analytics-management, Property 9: Event dropdown populated from config` |
| Backend valid payload | Property 10 | `Feature: ga4-analytics-management, Property 10: Backend accepts valid payload` |
| Backend invalid payload rejection | Property 11 | `Feature: ga4-analytics-management, Property 11: Backend rejects invalid payload` |

### Integration Tests

- Full save cycle: modify tags → click Save → verify API called → verify success toast → verify data reload
- Error recovery: API returns 500 → verify error toast → verify local state preserved
- Toggle persistence: flip toggle → verify PUT called with updated isActive

### Edge Case Tests

- Maximum limits: 20 tags with 30 parameters each
- Special characters in tag names (unicode, emoji)
- Concurrent save operations (button disabled prevents duplicates)
- Browser refresh during unsaved state
- Empty string vs whitespace-only inputs
