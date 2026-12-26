# Design Document: GA4 Dynamic Masters

## Overview

GA4 Dynamic Masters introduces a centrally managed master list of GA4 event types and parameter types, replacing the hardcoded `GA4_EVENT_TYPES` config file. The feature has two deliverables:

1. **Backend CRUD API** — A new Express router (`/api/ga4-masters`) backed by a Mongoose model (`ga4_master`) with full audit trail support via `adminLogsPlugin`. A dedicated validator utility follows the same pattern as `ga4-tags-validator.js`.

2. **Frontend — two component changes**
   - The `ga4-pages` component is fully rewritten as `Ga4MastersComponent` (selector `app-ga4-masters`), replacing all routing-page / permission_master logic with a standard list/filter/CRUD UI over the new API.
   - The `analytics` component's Parameter modal is updated to load `parameter` and `event` dropdowns dynamically from the new API instead of the static config.

The design follows existing project conventions throughout: Mongoose + Express on the backend; Angular 19 standalone components with `ApiService` + `SimpleAccessService` on the frontend; `verifyToken` / `resEncrypt` / `reqDecrypt` middleware on every protected endpoint; `res.send({ status, data })` response shape.

---

## Architecture

```mermaid
graph TD
    subgraph Frontend
        A[Ga4MastersComponent<br/>app-ga4-masters] -->|GET/POST/PUT/DELETE| API
        B[AnalyticsComponent] -->|GET ?type=event<br/>GET ?type=parameter| API
    end

    subgraph Backend
        API["/api/ga4-masters<br/>(ga4-masters.js router)"] --> MW[verifyToken → resEncrypt → reqDecrypt]
        MW --> CTRL[ga4-masters.controller.js]
        CTRL --> VAL[ga4-masters-validator.js]
        CTRL --> MODEL[ga4_master.js<br/>Mongoose Model]
        MODEL --> DB[(MongoDB<br/>ga4_masters collection)]
        MODEL --> AUDIT[adminLogsPlugin<br/>admin_logs collection]
    end

    C[server/app.js] -->|app.use '/api/ga4-masters'| API
```

### Key Architectural Decisions

- **Separate router + controller**: Matches every other feature in the codebase. The router declares middleware chains; the controller holds business logic.
- **Dedicated validator**: Pure functions in `ga4-masters-validator.js`, mirroring `ga4-tags-validator.js`. This keeps the controller thin and makes validation independently testable.
- **No base/filter endpoint**: Unlike `permission_master`, which is queried through the generic `/api/base/filter`, `ga4_master` gets its own typed API. This allows the validator to enforce `type` constraints at the HTTP boundary before any DB call.
- **Modal-level fetch in Analytics**: Masters data is fetched fresh each time the Parameter modal opens, not cached at component init. This ensures any changes to the master list are reflected immediately without a page reload.

---

## Components and Interfaces

### Backend

#### `server/models/ga4_master.js`
Mongoose schema for the `ga4_masters` collection.

```
Fields:
  type     : String, enum ['event','parameter'], required
  name     : String, required, maxlength 100
  value    : String, required, maxlength 100
  isActive : Boolean, default true
  timestamps: createdAt, updatedAt

Indexes:
  { type, value } unique
  { type, name  } unique
  { type, isActive, name } — supports efficient dropdown queries

Plugin: adminLogsPlugin
```

#### `server/utils/ga4-masters-validator.js`
Exports:
- `validateGa4Master(body)` → `{ valid: boolean, status: number, message: string }`
- `validateObjectId(id)` → `boolean`

#### `server/controllers/ga4-masters.controller.js`
Exports five handlers:

| Handler | Method | Path |
|---------|--------|------|
| `list` | GET | `/api/ga4-masters` |
| `create` | POST | `/api/ga4-masters` |
| `update` | PUT | `/api/ga4-masters/:id` |
| `remove` | DELETE | `/api/ga4-masters/:id` |

Response shape follows project convention:
```
Success: { status: true, data: <payload> }
Error:   { status: false, message: <string> }
```

Pagination response shape:
```
{ status: true, data: { items: [...], pagination: { totalItems, page, pageSize } } }
```

#### `server/routes/ga4-masters.js`
```
GET    /            verifyToken → resEncrypt → reqDecrypt → list
POST   /            verifyToken → resEncrypt → reqDecrypt → create
PUT    /:id         verifyToken → resEncrypt → reqDecrypt → update
DELETE /:id         verifyToken → resEncrypt → reqDecrypt → remove
```

#### `server/app.js` (update)
Add one line in the route registration block:
```js
const ga4MastersRouter = require('./routes/ga4-masters');
app.use('/api/ga4-masters', ga4MastersRouter);
```

---

### Frontend

#### `Ga4MastersComponent` (`src/app/ga4-pages/`)

Replaces the cloned routing-pages component entirely.

**Selector**: `app-ga4-masters`  
**Class**: `Ga4MastersComponent`  
**Template**: `ga4-pages.component.html`

State:
```typescript
interface Ga4Master {
  _id: string;
  type: string;          // 'event' | 'parameter'
  name: string;
  value: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// Filter state
filters: { type: string; name: string }

// Paginator
paginator: { page: number; pageSize: number; total: number }

// Modal
isEditModalOpen: boolean
selectedId: string | null
form: { type: VmsSelectOption | string; name: string; value: string; isActive: boolean }
formErrors: { type: string; name: string }

// Confirm-delete modal
isDeleteModalOpen: boolean
deleteTarget: Ga4Master | null

// Toast
showToast: boolean
toastMessage: string
toastType: 'success' | 'error'

// Access
editAccess: boolean
deleteAccess: boolean
```

Static options:
```typescript
typeOptions: VmsSelectOption[] = [
  { id: 'event',     itemName: 'Event'     },
  { id: 'parameter', itemName: 'Parameter' }
]
typeFilterOptions: VmsSelectOption[] = [
  { id: '', itemName: 'All' },
  ...typeOptions
]
statusOptions: VmsSelectOption[] = [
  { id: 'true',  itemName: 'Active'   },
  { id: 'false', itemName: 'Inactive' }
]
```

Key methods:
- `fetchData()` — `GET /api/ga4-masters?type=&name=&page=&pageSize=`
- `addNew()` — open blank modal
- `onActionClicked(event)` — route Edit / Delete actions
- `onSave()` — POST or PUT, close modal + refresh on success
- `confirmDelete()` — DELETE, refresh on success
- `search()` / `reset()` — filter helpers
- `onPageChange(event)` — pagination
- `initAccessControl()` — `SimpleAccessService.getData('Masters', 'GA4 Masters')`

Table columns:
```
Type | Name | Value | Status (badge)
```

Actions: Edit (editAccess), Delete (deleteAccess)

---

#### `AnalyticsComponent` — updated Parameter modal

New state additions:
```typescript
// Masters data
masterParameters: { id: string; itemName: string }[]   // from GET ?type=parameter
masterEvents:     { id: string; itemName: string }[]   // from GET ?type=event
isMastersLoading  = false
mastersLoadError  = ''

// Selected option objects for vms-select binding
selectedParameterOption: { id: string; itemName: string } | null = null
selectedEventOption:     { id: string; itemName: string } | null = null

// Stale-value warnings shown in edit mode
parameterStaleWarning: string
eventStaleWarning: string
```

Removed state:
- `eventTypes: Ga4EventType[]`
- `get eventTypeOptions()`
- `get selectedEventOption()` (replaced by new `selectedEventOption` field above)

Updated `parameterFormData`:
```typescript
parameterFormData = {
  // name and parameter are now derived from the selected master, not user-typed
  name:      '',   // set from master.name on selection
  parameter: '',   // set from master.value on selection
  event:     '',   // set from master event's value on selection
  isActive:  true,
}
```

Removed from `parameterFormData` (and from form validation): manual `name` and `parameter` text inputs — these are now derived from the dropdown selection.

New / updated methods:
- `loadMastersForModal(mode, existingParam?)` — fetches both types in parallel via `forkJoin`, sets dropdowns, handles pre-population for edit mode and stale-value detection.
- `openAddParameterModal(tagIndex)` — calls `loadMastersForModal('add')` before opening.
- `openEditParameterModal(tagIndex, paramIndex)` — calls `loadMastersForModal('edit', param)` before opening.
- `onParameterSelected(option)` — sets both `parameterFormData.name` and `parameterFormData.parameter` atomically.
- `onEventSelected(option)` — sets `parameterFormData.event`.
- Updated `validateParameterForm()` — validates only `parameter` (non-empty) and `event` (non-empty); no name/parameter key text inputs.
- Updated `saveParameter()` — persists name/parameter from master selection, event from event master's value.

Imports removed: `GA4_EVENT_TYPES`, `Ga4EventType` from `ga4-events.config`.  
Imports added: `forkJoin` from `rxjs`.

---

## Data Models

### `ga4_master` (MongoDB collection)

```javascript
{
  _id:       ObjectId,           // auto
  type:      'event'|'parameter', // required
  name:      String,             // required, max 100 chars
  value:     String,             // required, max 100 chars
  isActive:  Boolean,            // default true
  createdAt: Date,               // timestamps
  updatedAt: Date
}
```

Unique indexes:
- `{ type: 1, value: 1 }` — prevents duplicate technical keys within a type
- `{ type: 1, name: 1 }` — prevents duplicate display labels within a type

Supporting index:
- `{ type: 1, isActive: 1, name: 1 }` — covers dropdown-population queries (`type=event, isActive=true`, sorted by name)

### `Ga4Parameter` interface (unchanged shape, new derivation)

```typescript
interface Ga4Parameter {
  uuid:      string;   // crypto.randomUUID()
  name:      string;   // ← now set from master parameter record's `name`
  parameter: string;   // ← now set from master parameter record's `value`
  event:     string;   // ← now set from master event record's `value`
  isActive:  boolean;
}
```

The interface shape is **unchanged** — only the derivation changes (master lookup instead of manual text entry).

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Inactive records excluded from dropdown endpoints

*For any* collection of GA4_Master records with arbitrary `isActive` values, a GET request to `/api/ga4-masters?type=event` or `?type=parameter` (the dropdown-population paths) SHALL return only records where `isActive` is `true` — no inactive record shall appear in the response regardless of its other field values.

**Validates: Requirements 1.6**

---

### Property 2: Type filter is exact and non-leaking

*For any* dataset containing a mixture of `event` and `parameter` records, querying with `?type=event` SHALL return only records whose `type` field equals `'event'`, and querying with `?type=parameter` SHALL return only records whose `type` field equals `'parameter'`. No record of the opposite type shall appear in either filtered response.

**Validates: Requirements 2.3**

---

### Property 3: Pagination slice correctness

*For any* valid `page` (≥ 1) and `pageSize` (1–100) combination against a known dataset, the list response SHALL return exactly `min(pageSize, remainingItems)` records, the items' positions SHALL correspond to the correct offset `(page-1) * pageSize`, and the `pagination.totalItems` SHALL equal the total count of matching documents — regardless of which page or page size is requested.

**Validates: Requirements 2.2**

---

### Property 4: Create round-trip preserves all fields

*For any* valid (`type`, `name`, `value`) tuple, a POST to `/api/ga4-masters` SHALL succeed and the returned record SHALL have `type`, `name`, and `value` fields that exactly match the input values (after trim). A subsequent GET by `_id` SHALL return a record that also exactly matches those values.

**Validates: Requirements 2.4**

---

### Property 5: Update round-trip reflects new values

*For any* existing GA4_Master record and any valid (`type`, `name`, `value`) update payload that does not conflict with another record, a PUT to `/api/ga4-masters/:id` SHALL succeed and the returned record SHALL reflect the updated values. A subsequent GET SHALL return the same updated values.

**Validates: Requirements 2.6**

---

### Property 6: Delete removes from list

*For any* existing GA4_Master record, after a successful DELETE to `/api/ga4-masters/:id`, a GET to `/api/ga4-masters` SHALL not include that record in its `items` array — regardless of the record's `type`, `name`, `value`, or `isActive` state at the time of deletion.

**Validates: Requirements 2.9**

---

### Property 7: Validator rejects all invalid type values

*For any* input where `type` is missing, `null`, empty, or a non-empty string that is not exactly `'event'` or `'parameter'`, `validateGa4Master` SHALL return `{ valid: false }` with a message indicating the type constraint violation. The inverse also holds: `type` of exactly `'event'` or `'parameter'` SHALL not be rejected by the type check alone.

**Validates: Requirements 3.1**

---

### Property 8: Validator enforces name and value length bounds

*For any* `name` or `value` string, `validateGa4Master` SHALL reject (return `valid: false`) if and only if the trimmed length is 0 or the raw length exceeds 100 characters. For any string whose trimmed length is 1–100 inclusive, the field SHALL pass validation (all else equal). This holds for all possible character sequences within those length bounds.

**Validates: Requirements 3.2, 3.3**

---

### Property 9: Filter parameters propagate to GET request

*For any* combination of `type` filter value and `name` search string entered into the Ga4MastersComponent filter bar, triggering a search SHALL issue a GET request whose query parameters exactly reflect those filter values. The request parameters SHALL not leak values from a previous search.

**Validates: Requirements 4.2**

---

### Property 10: Reset clears all filter state

*For any* prior filter state (any `type` and `name` values), clicking Reset SHALL result in both filter fields being empty and a new GET request being issued with no `type` or `name` query parameters. The paginator SHALL reset to page 1.

**Validates: Requirements 4.3**

---

### Property 11: Table renders all record fields correctly

*For any* array of GA4_Master records returned by the API, the rendered `VmsTableComponent` rows SHALL display the correct `type`, `name`, `value`, and `status` (badge) values for each record — no field shall be swapped, omitted, or corrupted in the rendering step.

**Validates: Requirements 4.4**

---

### Property 12: Edit modal pre-populates all fields from record

*For any* existing GA4_Master record, opening the Edit modal SHALL pre-populate the Type dropdown, Name input, Value input, and Status toggle with the exact values stored on that record. No field shall default to a different value than the record's current value.

**Validates: Requirements 4.8**

---

### Property 13: Successful API operations show success toast; failures show error toast

*For any* API operation (create, update, delete) that succeeds (2xx response), the component SHALL display a success toast. *For any* API operation that fails (non-2xx or network error), the component SHALL display an error toast. The toast type SHALL never be inverted (error on success, or success on error).

**Validates: Requirements 4.14, 4.15**

---

### Property 14: Opening Parameter modal fetches both master types

*For any* valid tag index, opening the Add or Edit Parameter modal SHALL trigger exactly one GET request for `?type=parameter` and exactly one GET request for `?type=event`. Both requests SHALL be made regardless of the modal mode (add vs. edit).

**Validates: Requirements 5.1, 5.2**

---

### Property 15: Parameter selection updates name and parameter atomically

*For any* GA4_Master `parameter` record selected from the dropdown, the component SHALL set `parameterFormData.name` to the master's `name` field AND `parameterFormData.parameter` to the master's `value` field in the same change cycle. It SHALL never be possible for `name` to reflect one selection while `parameter` reflects a previous selection.

**Validates: Requirements 5.6, 5.10**

---

### Property 16: Saved parameter reflects master field values

*For any* GA4_Master parameter record selected as Parameter and any GA4_Master event record selected as Event, when the Parameter modal is saved, the resulting `Ga4Parameter` SHALL have `name` equal to the selected master parameter's `name`, `parameter` equal to the selected master parameter's `value`, and `event` equal to the selected master event's `value`.

**Validates: Requirements 5.6, 5.7**

---

### Property 17: Edit modal pre-selects dropdown by master value match

*For any* existing `Ga4Parameter` record opened in Edit mode, and any fetched masters list that contains a matching entry, the Parameter dropdown SHALL pre-select the option whose `value` field equals `param.parameter`, and the Event dropdown SHALL pre-select the option whose `value` field equals `param.event`. Pre-selection logic SHALL match by `value` field only, not by `name` or index.

**Validates: Requirements 6.1, 6.2**

---

## Error Handling

### Backend

| Scenario | HTTP Status | Response |
|----------|-------------|----------|
| Missing or invalid `type` | 400 | `{ status: false, message: 'type must be event or parameter' }` |
| Missing / empty / over-100-char `name` | 400 | `{ status: false, message: 'name is required and must not exceed 100 characters' }` |
| Missing / empty / over-100-char `value` | 400 | `{ status: false, message: 'value is required and must not exceed 100 characters' }` |
| Malformed ObjectId on PUT/DELETE | 400 | `{ status: false, message: 'Invalid ID format' }` |
| Duplicate `type+name` or `type+value` (POST) | 409 | `{ status: false, message: 'Duplicate entry: name or value already exists for this type' }` |
| Duplicate `type+name` or `type+value` (PUT) | 409 | Same as above |
| Record not found (PUT / DELETE) | 404 | `{ status: false, message: 'Record not found' }` |
| Unexpected server error | 500 | `{ status: false, message: 'Internal server error' }` |

Duplicate detection: the controller catches MongoDB error code `11000` and maps it to 409. The duplicate key error's `keyValue` field is inspected to distinguish `name` vs `value` violations for a more precise message if needed.

### Frontend — Ga4MastersComponent

- **List fetch fails**: Show error toast; `items` stays as last good value (or empty on first load).
- **Save fails (modal open)**: Keep modal open; show error toast with server message or generic fallback.
- **Delete fails**: Keep record in table; show error toast.
- **Save with missing Type or Name**: Inline validation errors shown next to failing fields; no API call made.

### Frontend — AnalyticsComponent

- **Masters fetch fails on modal open**: Show error toast with retry action; block modal from opening.
- **One of the two parallel fetches fails**: Treat as total failure — show error toast; modal stays closed.
- **Empty masters list for a type**: Render the corresponding dropdown disabled with placeholder "No options available"; disable Save button.
- **Stale value (edit mode)**: Render dropdown unselected with placeholder identifying the stale value; disable Save until user selects a valid replacement.

---

## Testing Strategy

### Unit Tests

Unit tests cover pure functions and component state logic in isolation:

- `ga4-masters-validator.js` — all validation branches (valid inputs, each invalid type, name too long, name empty/whitespace, value too long, value empty, ObjectId format check).
- `Ga4MastersComponent` — filter building, pagination state updates, modal open/close with correct form state, inline validation error display, access control flags.
- `AnalyticsComponent` — `onParameterSelected` atomically sets both fields, `saveParameter` builds correct `Ga4Parameter` shape from master selections, stale-value detection logic, `validateParameterForm` with the new 2-field validation.

### Property-Based Tests

This feature's validation logic and data transformation functions are well-suited for property-based testing. Use the project's JavaScript/TypeScript test runner (Jest/Vitest) with **fast-check** for PBT.

Each property test runs a minimum of **100 iterations**.

Tag format: `// Feature: ga4-dynamic-masters, Property N: <property text>`

| Property | Target | Generator |
|----------|--------|-----------|
| P1: Inactive records excluded | Controller list handler (mock DB) | Arbitrary arrays of records with random isActive |
| P2: Type filter non-leaking | Controller list handler (mock DB) | Mixed event/parameter record arrays |
| P3: Pagination slice correctness | Controller list handler (mock DB) | Random page ∈ [1,50], pageSize ∈ [1,100] |
| P4: Create round-trip | Validator + model mock | Random valid (type, name, value) tuples |
| P5: Update round-trip | Controller update (mock DB) | Any existing record + valid update payload |
| P6: Delete removes from list | Controller delete + list (mock DB) | Any existing record |
| P7: Validator rejects invalid types | `validateGa4Master` pure function | Any string not in ['event','parameter'] |
| P8: Validator enforces length bounds | `validateGa4Master` pure function | Strings of length 0, 1–100, 101–500 |
| P9: Filter params propagate to GET | `Ga4MastersComponent.buildQueryParams()` | Random type + name filter values |
| P10: Reset clears filter | `Ga4MastersComponent.reset()` | Any prior filter state |
| P11: Table renders fields correctly | Table row mapping function | Any array of Ga4Master records |
| P12: Edit modal pre-populates | `Ga4MastersComponent.editRecord()` | Any Ga4Master record |
| P13: Toast type matches outcome | Component toast logic | Any success/error API result |
| P14: Modal open fetches both types | `AnalyticsComponent.loadMastersForModal()` | Any tagIndex |
| P15: Parameter selection atomic | `AnalyticsComponent.onParameterSelected()` | Any GA4_Master parameter record |
| P16: Saved parameter reflects master | `AnalyticsComponent.saveParameter()` | Any (master param, master event) pair |
| P17: Edit pre-selects by value match | `AnalyticsComponent.loadMastersForModal('edit', param)` | Any Ga4Parameter + masters list |

### Integration Tests

- **Backend** — Spin up an in-memory MongoDB (mongoosemorial or mongomem):
  - POST creates a document queryable by GET.
  - Duplicate type+value returns 409.
  - Duplicate type+name returns 409.
  - PUT on non-existent ID returns 404.
  - DELETE on non-existent ID returns 404.
  - GET with `?type=event` returns no parameter records.
  - GET with invalid type returns 400.

### Smoke Tests

- Route mounting: `GET /api/ga4-masters` returns something (not 404 "route not found").
- `adminLogsPlugin` is applied: Creating a record produces an entry in the `admin_logs` collection.
- `Ga4MastersComponent` selector is `app-ga4-masters` and class is `Ga4MastersComponent`.
- `AnalyticsComponent` no longer imports from `ga4-events.config`.
