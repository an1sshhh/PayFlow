# Implementation Plan: GA4 Dynamic Masters

## Overview

Implement the GA4 Dynamic Masters feature in two layers: (1) a backend CRUD API (`/api/ga4-masters`) backed by a new Mongoose model with `adminLogsPlugin`, and (2) two frontend changes — a fully rewritten `Ga4MastersComponent` for admin management and an updated `AnalyticsComponent` parameter modal that replaces the static event config with live API calls.

All backend files are plain JavaScript following existing Express/Mongoose conventions. All frontend files are TypeScript Angular 19 standalone components.

---

## Tasks

- [x] 1. Create the GA4 Master Mongoose model
  - [x] 1.1 Create `server/models/ga4_master.js`
    - Define schema fields: `type` (enum `['event','parameter']`, required), `name` (String, required, maxlength 100), `value` (String, required, maxlength 100), `isActive` (Boolean, default true), `{ timestamps: true }`
    - Apply `adminLogsPlugin` from `../middleware/audit` (same pattern as `permission_master.js`)
    - Add unique compound indexes `{ type: 1, value: 1 }` and `{ type: 1, name: 1 }`
    - Add supporting index `{ type: 1, isActive: 1, name: 1 }` for efficient dropdown-population queries
    - Export `mongoose.model('ga4_master', ga4MasterSchema)`
    - _Requirements: 1.1, 1.2, 1.3, 1.4_

- [x] 2. Create the GA4 Masters validator utility
  - [x] 2.1 Create `server/utils/ga4-masters-validator.js` with two exported pure functions
    - `validateGa4Master(body)` — returns `{ valid: boolean, status: number, message: string }`; rejects if `type` is not exactly `'event'` or `'parameter'`; rejects if `name` is absent, trimmed-empty, or raw length > 100; rejects if `value` is absent, trimmed-empty, or raw length > 100
    - `validateObjectId(id)` — returns `boolean` via `mongoose.Types.ObjectId.isValid(id)`
    - Follow the same JSDoc and export pattern as `server/utils/ga4-tags-validator.js`
    - _Requirements: 3.1, 3.2, 3.3, 3.4_

  - [ ]* 2.2 Write property test for `validateGa4Master` — type validation (Property 7)
    - **Property 7: Validator rejects all invalid type values**
    - File: `server/tests/ga4-masters.property.test.js`
    - Use `fast-check`: generate arbitrary strings not in `['event','parameter']`; assert `valid === false`; also assert `'event'` and `'parameter'` pass the type check when name/value are also valid
    - Tag: `// Feature: ga4-dynamic-masters, Property 7`
    - **Validates: Requirements 3.1**

  - [ ]* 2.3 Write property test for `validateGa4Master` — name/value length bounds (Property 8)
    - **Property 8: Validator enforces name and value length bounds**
    - File: `server/tests/ga4-masters.property.test.js`
    - Use `fast-check`: generate strings of trimmed length 0, 1–100, and 101–500; assert rejection iff trimmed length is 0 or raw length exceeds 100
    - Tag: `// Feature: ga4-dynamic-masters, Property 8`
    - **Validates: Requirements 3.2, 3.3**

- [x] 3. Checkpoint — validator ready
  - Confirm `validateGa4Master` and `validateObjectId` are importable and all validator tests pass before proceeding to the controller.

- [x] 4. Create `server/controllers/ga4-masters.controller.js`
  - [x] 4.1 Implement the `list` handler
    - Read `type`, `page` (default 1), `pageSize` (default 20, max 100), and optional `isActive` from `req.query`
    - If `type` is provided but not `'event'` or `'parameter'`, respond `{ status: false, message: 'type must be event or parameter' }` HTTP 400
    - Build filter: include `type` when provided; include `isActive: true` only when `req.query.isActive === 'true'` (analytics dropdown path); otherwise return all records (management page)
    - Return `{ status: true, data: { items, pagination: { totalItems, page, pageSize } } }` sorted by `name` ascending
    - _Requirements: 2.2, 2.3, 1.6_

  - [x] 4.2 Implement the `create` handler
    - Call `validateGa4Master(req.body)`; return validator's `status` and `message` if invalid
    - `Ga4Master.create({ type, name: name.trim(), value: value.trim(), isActive: isActive ?? true })`
    - Catch MongoDB error code `11000`; respond HTTP 409 `{ status: false, message: 'Duplicate entry: name or value already exists for this type' }`
    - On success respond HTTP 201 `{ status: true, data: <createdRecord> }`
    - _Requirements: 2.4, 2.5, 1.5_

  - [x] 4.3 Implement the `update` handler
    - Validate `:id` via `validateObjectId`; if invalid respond HTTP 400 `{ status: false, message: 'Invalid ID format' }`
    - Call `validateGa4Master(req.body)`; return errors if invalid
    - `findByIdAndUpdate` with `{ new: true, runValidators: true }`; if `null` respond HTTP 404 `'Record not found'`
    - Catch `11000`; respond HTTP 409 as in `create`
    - On success respond `{ status: true, data: <updatedRecord> }`
    - _Requirements: 2.6, 2.7, 2.8, 1.5_

  - [x] 4.4 Implement the `remove` handler
    - Validate `:id`; if invalid respond HTTP 400 `'Invalid ID format'`
    - `findByIdAndDelete`; if `null` respond HTTP 404 `'Record not found'`
    - On success respond `{ status: true, message: 'Record deleted successfully' }`
    - _Requirements: 2.9, 2.10, 3.4_

  - [ ]* 4.5 Write unit tests for all four handlers using a mock Mongoose model
    - `list`: returns only matching-type records with correct pagination
    - `create`: returns 409 on duplicate key, 201 on success
    - `update`: returns 400 on bad ID, 404 on missing record, 409 on duplicate, 200 on success
    - `remove`: returns 400 on bad ID, 404 on missing record, 200 on success
    - _Requirements: 2.2–2.10_

- [x] 5. Create the Express router and register it in `app.js`
  - [x] 5.1 Create `server/routes/ga4-masters.js`
    - Import `express`, `verifyToken`, `resEncrypt`, `reqDecrypt` — same pattern as `server/routes/merchant.js`
    - Import `{ list, create, update, remove }` from `../controllers/ga4-masters.controller`
    - Register: `GET /` → list, `POST /` → create, `PUT /:id` → update, `DELETE /:id` → remove — all guarded by `verifyToken, resEncrypt, reqDecrypt`
    - `module.exports = router`
    - _Requirements: 2.1_

  - [x] 5.2 Register the router in `server/app.js`
    - Add `const ga4MastersRouter = require('./routes/ga4-masters');` in the router imports block
    - Add `app.use('/api/ga4-masters', ga4MastersRouter);` after the `app.use('/api/admin-menu', adminMenuRouter)` line
    - _Requirements: 2.11_

- [x] 6. Checkpoint — backend complete
  - Start the server; confirm `GET /api/ga4-masters` returns valid JSON and the model is wired to `adminLogsPlugin`. Ask the user if any questions arise before moving to the frontend.

- [~] 7. Rewrite `Ga4MastersComponent` TypeScript
  - [x] 7.1 Fully rewrite `src/app/ga4-pages/ga4-pages.component.ts` as `Ga4MastersComponent`
    - Change selector to `app-ga4-masters`, class to `Ga4MastersComponent`
    - Remove all routing-page / `permission_master` logic (panel, parentId, pageId, icon, svg, accessText, `permissionOptions`, `selectedPermissions`, `loadAllNodes`, `refreshParentOptions`)
    - Define `Ga4Master` interface: `{ _id, type, name, value, isActive, createdAt, updatedAt }`
    - State: `items`, `isLoading`, `paginator: { page, pageSize, total }`, `filters: { type: string; name: string }`, `form: { type, name, value, isActive }`, `formErrors: { type: string; name: string }`, `isEditModalOpen`, `selectedId`, `isDeleteModalOpen`, `deleteTarget`, `showToast`, `toastMessage`, `toastType`, `editAccess`, `deleteAccess`
    - Static options: `typeOptions`, `typeFilterOptions` (with `All`), `statusOptions`
    - Implement: `fetchData()` (GET /api/ga4-masters with filters + pagination), `addNew()`, `onActionClicked()`, `onSave()` (POST or PUT), `confirmDelete()` (DELETE), `search()`, `reset()`, `onPageChange()`, `initAccessControl()` (`SimpleAccessService.getData('Masters', 'GA4 Masters')`)
    - _Requirements: 4.1–4.16_

  - [ ]* 7.2 Write unit tests for `Ga4MastersComponent` state logic
    - `fetchData()` builds correct query params from `filters` and `paginator`
    - `reset()` clears both filter fields and sets `paginator.page` to 1
    - `onSave()` with missing `type` or `name` sets `formErrors` without calling `ApiService`
    - `initAccessControl()` sets `editAccess`/`deleteAccess` from service response
    - _Requirements: 4.2, 4.3, 4.11, 4.13_

- [~] 8. Rewrite `Ga4MastersComponent` HTML template
  - [x] 8.1 Fully rewrite `src/app/ga4-pages/ga4-pages.component.html`
    - Filter bar: Type `VmsSelectComponent` (`typeFilterOptions`), Name `VmsInputComponent`, Search and Reset `VmsButtonComponent`
    - Add button: shown only when `editAccess` is true
    - `VmsTableComponent` columns: Type, Name, Value, Status (badge); table actions: Edit (requires `editAccess`), Delete (requires `deleteAccess`)
    - `VmsPaginationComponent` bound to `paginator`
    - Add/Edit `VmsModalComponent` with: Type dropdown, Name input, Value input, Status toggle; inline error `<span>` for `formErrors.type` and `formErrors.name`; Save and Cancel buttons
    - Confirm-delete `VmsModalComponent` showing the record's name
    - `VmsToastComponent` for success/error feedback
    - Loading spinner guard `*ngIf="isLoading"` on the table area
    - _Requirements: 4.1, 4.4, 4.5, 4.6, 4.7, 4.8, 4.11, 4.12, 4.14, 4.15_

- [~] 9. Checkpoint — management page complete
  - Confirm `Ga4MastersComponent` renders correctly at selector `app-ga4-masters`, and filter/CRUD/pagination flows work. Ask the user if any questions arise.

- [~] 10. Update `AnalyticsComponent` TypeScript — masters loading
  - [x] 10.1 Add masters state and `loadMastersForModal` to `analytics.component.ts`
    - Add `import { forkJoin } from 'rxjs'`; remove `import { GA4_EVENT_TYPES, Ga4EventType }` from `ga4-events.config`
    - Add state: `isMastersLoading = false`, `mastersLoadError = ''`, `masterParameters: { id: string; itemName: string }[] = []`, `masterEvents: { id: string; itemName: string }[] = []`, `selectedParameterOption: { id: string; itemName: string } | null = null`, `parameterStaleWarning = ''`, `eventStaleWarning = ''`
    - Remove: `eventTypes: Ga4EventType[]`, `get eventTypeOptions()`, existing `get selectedEventOption()` getter
    - Implement `loadMastersForModal(mode: 'add' | 'edit', existingParam?: Ga4Parameter)`: set `isMastersLoading = true`; use `forkJoin` to call `GET /api/ga4-masters?type=parameter&isActive=true` and `GET /api/ga4-masters?type=event&isActive=true` in parallel; on success map `data.items` to `{ id: master._id, itemName: master.name }`; in edit mode find pre-selected options by matching `master.value` against `existingParam.parameter`/`existingParam.event`; set stale warnings when no match found; on any error show error toast and return early without opening modal; always clear `isMastersLoading`
    - Update `openAddParameterModal(tagIndex)`: call `loadMastersForModal('add')`; open modal only on success
    - Update `openEditParameterModal(tagIndex, paramIndex)`: call `loadMastersForModal('edit', param)`; open modal only on success
    - _Requirements: 5.1, 5.2, 5.3, 5.8, 5.9, 6.1, 6.2, 6.3, 6.4, 6.5_

- [~] 11. Update `AnalyticsComponent` TypeScript — selection, validation, save
  - [x] 11.1 Implement `onParameterSelected`, update `validateParameterForm` and `saveParameter`
    - `onParameterSelected(option)`: atomically set `parameterFormData.name = option.itemName` AND `parameterFormData.parameter = option.id` in the same synchronous block; set `selectedParameterOption = option`; clear `parameterStaleWarning`
    - `onEventSelected(option)`: set `parameterFormData.event = option.id`; set `selectedEventOption = option`; clear `eventStaleWarning`
    - Update `validateParameterForm()`: validate only that `parameterFormData.parameter` is non-empty and `parameterFormData.event` is non-empty; remove all manual name/parameter-key text validations
    - Update `saveParameter()`: build `Ga4Parameter` with `name = parameterFormData.name`, `parameter = parameterFormData.parameter`, `event = parameterFormData.event` (all set by selection handlers)
    - _Requirements: 5.4, 5.5, 5.6, 5.7, 5.10, 5.11, 5.12_

  - [ ]* 11.2 Write unit tests for updated `AnalyticsComponent` methods
    - `onParameterSelected` sets both `name` and `parameter` atomically and never leaves them mismatched
    - `saveParameter` builds `Ga4Parameter` with correct `name`, `parameter`, and `event` from master selections
    - `validateParameterForm` returns false when `parameter` or `event` is empty; true when both are set
    - Stale-value detection sets `parameterStaleWarning`/`eventStaleWarning` when values are absent from masters
    - _Requirements: 5.6, 5.7, 5.10, 6.1, 6.2, 6.3, 6.4_

- [ ] 12. Update `AnalyticsComponent` HTML template
  - [~] 12.1 Update the Parameter modal section in `analytics.component.html`
    - Remove `vms-field-group` for "Parameter Name" (ngModel text input for `parameterFormData.name`)
    - Remove `vms-field-group` for "Parameter Key" (ngModel text input for `parameterFormData.parameter`)
    - Add `vms-field-group` for "Parameter" dropdown: `VmsSelectComponent` with `[options]="masterParameters"`, `[selected]="selectedParameterOption"`, `(selectionChange)="onParameterSelected($event)"`, `[disabled]="isMastersLoading || parameterModalMode === 'view'"`, required indicator, error span for `parameterFormErrors.parameter`
    - Add stale-warning `<span>` below Parameter dropdown (shown when `parameterStaleWarning` is non-empty)
    - Update "Event" field: replace `[options]="eventTypeOptions"` with `[options]="masterEvents"`; keep `(selectionChange)="onEventSelected($event)"`
    - Add stale-warning `<span>` below Event dropdown (shown when `eventStaleWarning` is non-empty)
    - Add loading block `*ngIf="isMastersLoading"` showing `vms-spinner` in place of the form fields
    - Update Save button: `[disabled]="isSaving || isMastersLoading || !!mastersLoadError"`
    - Status toggle remains visible only in edit mode (unchanged)
    - _Requirements: 5.4, 5.5, 5.9, 5.11, 5.12, 6.3, 6.4_

- [~] 13. Checkpoint — full feature complete
  - Run Angular build; confirm zero TypeScript errors. Confirm `GA4_EVENT_TYPES` is no longer imported. Confirm Parameter modal shows only Parameter/Event dropdowns with no text inputs. Ask the user if any questions arise.

- [ ] 14. Write property-based tests — backend (Properties 1–8)
  - [-] 14.1 Add Properties 1, 2, 3 to `server/tests/ga4-masters.property.test.js` — list endpoint behavior
    - Use `fast-check`; minimum 100 iterations per property
    - **Property 1**: For arrays with random `isActive` values, `list` with `isActive=true` returns only `isActive: true` records — **Validates: Requirements 1.6**
    - **Property 2**: For mixed-type datasets, `?type=event` returns only `event` records; `?type=parameter` returns only `parameter` records — **Validates: Requirements 2.3**
    - **Property 3**: For random `page` ∈ [1,50] and `pageSize` ∈ [1,100], response returns exactly `min(pageSize, remaining)` items and `pagination.totalItems` equals total matching docs — **Validates: Requirements 2.2**
    - Tags: `// Feature: ga4-dynamic-masters, Property 1`, `Property 2`, `Property 3`

  - [-] 14.2 Add Properties 4, 5, 6 to `server/tests/ga4-masters.property.test.js` — create/update/delete
    - **Property 4**: Any valid `(type, name, value)` POST creates a record whose returned fields exactly match (after trim); subsequent GET confirms — **Validates: Requirements 2.4**
    - **Property 5**: Any valid PUT on an existing record returns updated values; subsequent GET confirms — **Validates: Requirements 2.6**
    - **Property 6**: After a successful DELETE, GET list does not include the deleted record regardless of prior state — **Validates: Requirements 2.9**

- [ ] 15. Write property-based tests — frontend (Properties 9–17)
  - [-] 15.1 Add Properties 9, 10, 11, 12, 13 to `server/tests/ga4-masters.property.test.js` — Ga4MastersComponent
    - **Property 9**: Any `type`/`name` filter values produce a GET request whose query params exactly reflect those values — **Validates: Requirements 4.2**
    - **Property 10**: After `reset()`, both filter fields are empty and `paginator.page` is 1 — **Validates: Requirements 4.3**
    - **Property 11**: Any array of `Ga4Master` records maps to table rows with correct `type`, `name`, `value`, and `status` — **Validates: Requirements 4.4**
    - **Property 12**: Opening Edit modal for any `Ga4Master` record pre-populates all four form fields with exact current values — **Validates: Requirements 4.8**
    - **Property 13**: Successful API calls trigger success toast; failed calls trigger error toast — never inverted — **Validates: Requirements 4.14, 4.15**

  - [ ] 15.2 Add Properties 14, 15, 16, 17 to `server/tests/ga4-masters.property.test.js` — AnalyticsComponent
    - **Property 14**: Opening Add or Edit Parameter modal triggers exactly one GET for `?type=parameter` and one GET for `?type=event`, regardless of mode — **Validates: Requirements 5.1, 5.2**
    - **Property 15**: `onParameterSelected` atomically sets `parameterFormData.name = master.name` AND `parameterFormData.parameter = master.value` — never mismatched — **Validates: Requirements 5.6, 5.10**
    - **Property 16**: `saveParameter()` produces `Ga4Parameter` with `name = master.name`, `parameter = master.value`, `event = masterEvent.value` — **Validates: Requirements 5.6, 5.7**
    - **Property 17**: `loadMastersForModal('edit', param)` pre-selects dropdowns by matching `value` field only — **Validates: Requirements 6.1, 6.2**

- [~] 16. Final checkpoint — all tests pass
  - Run all unit and property-based tests. Zero TypeScript compile errors. `GA4_EVENT_TYPES` import absent from analytics component. Ask the user if any questions arise.

- [x] 3. Create the GA4 Masters controller
  - [x] 3.1 Implement the `list` handler in `server/controllers/ga4-masters.controller.js`
    - Parse optional `?type`, `?name`, `?page`, `?pageSize` query params; reject invalid `type` with HTTP 400; default page 1, pageSize 20, cap pageSize at 100; query `ga4_master` with optional filters; return `{ status: true, data: { items, pagination: { totalItems, page, pageSize } } }`
    - _Requirements: 2.2, 2.3_

  - [ ]* 3.2 Write property test for list handler — inactive records excluded (Property 1)
    - **Property 1: Inactive records excluded from dropdown endpoints**
    - File: `server/tests/ga4-masters-controller.property.test.js`
    - Mock `ga4_master`; generate record arrays with arbitrary `isActive` values; assert no inactive record appears when querying with `isActive=true`
    - Tag: `// Feature: ga4-dynamic-masters, Property 1`
    - **Validates: Requirements 1.6**

  - [ ]* 3.3 Write property test for list handler — type filter non-leaking (Property 2)
    - **Property 2: Type filter is exact and non-leaking**
    - File: `server/tests/ga4-masters-controller.property.test.js`
    - Use `fast-check`: generate mixed event/parameter record arrays; assert `?type=event` returns only `type==='event'` records and vice versa
    - Tag: `// Feature: ga4-dynamic-masters, Property 2`
    - **Validates: Requirements 2.3**

  - [ ]* 3.4 Write property test for list handler — pagination slice correctness (Property 3)
    - **Property 3: Pagination slice correctness**
    - File: `server/tests/ga4-masters-controller.property.test.js`
    - Use `fast-check`: generate page ∈ [1,50] and pageSize ∈ [1,100]; assert returned item count equals `min(pageSize, remaining)` and `pagination.totalItems` equals total matching count
    - Tag: `// Feature: ga4-dynamic-masters, Property 3`
    - **Validates: Requirements 2.2**

  - [x] 3.5 Implement the `create` handler in `server/controllers/ga4-masters.controller.js`
    - Call `validateGa4Master(req.body)`; on failure respond 400 with validator message; call `ga4_master.create(...)`; catch MongoDB error code `11000` → respond 409 with `'Duplicate entry: name or value already exists for this type'`; on success respond `{ status: true, data: <created record> }`
    - _Requirements: 2.4, 2.5, 1.5_

  - [ ]* 3.6 Write property test for create round-trip (Property 4)
    - **Property 4: Create round-trip preserves all fields**
    - File: `server/tests/ga4-masters-controller.property.test.js`
    - Use `fast-check`: generate valid `(type, name, value)` tuples; assert POST response record matches trimmed input; assert subsequent GET by `_id` returns matching values
    - Tag: `// Feature: ga4-dynamic-masters, Property 4`
    - **Validates: Requirements 2.4**

  - [x] 3.7 Implement the `update` handler in `server/controllers/ga4-masters.controller.js`
    - Validate `:id` with `validateObjectId`; respond 400 on bad format; call `validateGa4Master(req.body)`; respond 400 on invalid body; find-and-update with `{ new: true }`; catch 11000 → 409; not found → 404; on success respond `{ status: true, data: <updated record> }`
    - _Requirements: 2.6, 2.7, 2.8, 3.4_

  - [ ]* 3.8 Write property test for update round-trip (Property 5)
    - **Property 5: Update round-trip reflects new values**
    - File: `server/tests/ga4-masters-controller.property.test.js`
    - Use `fast-check`: generate an existing record and a non-conflicting update payload; assert PUT response and subsequent GET both reflect the updated values
    - Tag: `// Feature: ga4-dynamic-masters, Property 5`
    - **Validates: Requirements 2.6**

  - [x] 3.9 Implement the `remove` handler in `server/controllers/ga4-masters.controller.js`
    - Validate `:id`; respond 400 on bad format; find-and-delete; respond 404 if not found; on success respond `{ status: true, message: 'Record deleted successfully' }`
    - _Requirements: 2.9, 2.10, 3.4_

  - [ ]* 3.10 Write property test for delete removes from list (Property 6)
    - **Property 6: Delete removes from list**
    - File: `server/tests/ga4-masters-controller.property.test.js`
    - Use `fast-check`: generate any existing record; assert that after DELETE the subsequent GET `items` array does not contain that record's `_id`
    - Tag: `// Feature: ga4-dynamic-masters, Property 6`
    - **Validates: Requirements 2.9**


- [x] 4. Create the Express router and register in app.js
  - [x] 4.1 Create `server/routes/ga4-masters.js`
    - Import `verifyToken`, `resEncrypt`, `reqDecrypt` middleware (same imports as `server/routes/merchant.js`)
    - Import `{ list, create, update, remove }` from `../controllers/ga4-masters.controller`
    - Wire routes: `GET /` → `verifyToken → resEncrypt → reqDecrypt → list`; `POST /` → same middleware → `create`; `PUT /:id` → same → `update`; `DELETE /:id` → same → `remove`
    - _Requirements: 2.1_

  - [x] 4.2 Update `server/app.js` to register the new router
    - Add `const ga4MastersRouter = require('./routes/ga4-masters');` in the router imports block alongside the other router requires
    - Add `app.use('/api/ga4-masters', ga4MastersRouter);` alongside the other `/api/…` registrations
    - _Requirements: 2.11_

- [x] 5. Checkpoint — backend complete
  - Ensure all property tests in `server/tests/` pass and `GET /api/ga4-masters` returns a valid response. Ask the user if questions arise.


---

## Notes

- Tasks marked with `*` are optional test sub-tasks and can be skipped for a faster initial delivery; all non-starred tasks are required.
- Backend tasks are plain JavaScript; frontend tasks are TypeScript Angular 19 standalone components.
- The `Ga4Parameter` interface shape is **unchanged** — only the derivation of `name`, `parameter`, and `event` changes (master dropdown selection instead of manual text entry).
- The `list` handler distinguishes the management-page call (no `isActive` filter) from the analytics dropdown call (`?isActive=true`) via the presence of the `isActive` query parameter.
- Property-based tests use `fast-check` with a minimum of 100 iterations; tag format: `// Feature: ga4-dynamic-masters, Property N: <text>`.
- All 17 correctness properties from the design document are covered in tasks 14 and 15.

---

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "4.1"] },
    { "id": 3, "tasks": ["4.2", "4.3", "4.4"] },
    { "id": 4, "tasks": ["4.5", "5.1"] },
    { "id": 5, "tasks": ["5.2"] },
    { "id": 6, "tasks": ["7.1"] },
    { "id": 7, "tasks": ["7.2", "8.1"] },
    { "id": 8, "tasks": ["10.1"] },
    { "id": 9, "tasks": ["11.1"] },
    { "id": 10, "tasks": ["11.2", "12.1"] },
    { "id": 11, "tasks": ["14.1"] },
    { "id": 12, "tasks": ["14.2", "15.1"] },
    { "id": 13, "tasks": ["15.2"] }
  ]
}
```

- [x] 6. Rewrite `Ga4MastersComponent` TypeScript
  - [x] 6.1 Fully rewrite `src/app/ga4-pages/ga4-pages.component.ts` as `Ga4MastersComponent`
    - Change selector to `app-ga4-masters`, class to `Ga4MastersComponent`; remove all `permission_master`, routing-page, panel/parentId/pageId/svg/icon/accessText logic
    - Define `Ga4Master` interface: `{ _id, type, name, value, isActive, createdAt, updatedAt }`
    - Declare state: `items`, `isLoading`, `paginator: { page, pageSize, total }`, `filters: { type: string; name: string }`, `form: { type, name, value, isActive }`, `formErrors: { type: string; name: string }`, `isEditModalOpen`, `selectedId`, `isDeleteModalOpen`, `deleteTarget`, `showToast`, `toastMessage`, `toastType`, `editAccess`, `deleteAccess`
    - Static options: `typeOptions`, `typeFilterOptions` (with `All`), `statusOptions`
    - Implement `buildQueryParams()` as a pure helper returning the query object from current `filters` + `paginator` (needed for Property 9 testing)
    - Implement `fetchData()` calling `GET /api/ga4-masters` with `buildQueryParams()` result
    - Implement `addNew()`, `onActionClicked()`, `onSave()` (POST or PUT — close modal and refresh on success, keep open on failure), `confirmDelete()`, `search()`, `reset()`, `onPageChange()`, `initAccessControl()` calling `SimpleAccessService.getData('Masters', 'GA4 Masters')`
    - Keep `Subject` / `takeUntil` for access-control subscription cleanup
    - _Requirements: 4.1, 4.2, 4.3, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 4.13, 4.14, 4.15, 4.16_

  - [ ]* 6.2 Write property test — filter params propagate to GET request (Property 9)
    - **Property 9: Filter parameters propagate to GET request**
    - Use `fast-check`: generate arbitrary `type` and `name` filter values; call `buildQueryParams()`; assert the returned object exactly reflects those values with no residue from a previous search
    - Tag: `// Feature: ga4-dynamic-masters, Property 9`
    - **Validates: Requirements 4.2**

  - [ ]* 6.3 Write property test — reset clears all filter state (Property 10)
    - **Property 10: Reset clears all filter state**
    - Use `fast-check`: set arbitrary prior filter state; call `reset()`; assert both filter fields are empty, `paginator.page === 1`, and `buildQueryParams()` emits no `type` or `name` params
    - Tag: `// Feature: ga4-dynamic-masters, Property 10`
    - **Validates: Requirements 4.3**

  - [ ]* 6.4 Write property test — table renders all record fields correctly (Property 11)
    - **Property 11: Table renders all record fields correctly**
    - Use `fast-check`: generate arbitrary arrays of `Ga4Master` records; assert the row-mapping logic produces rows with correct `type`, `name`, `value`, and `status` values — no field swapped, omitted, or corrupted
    - Tag: `// Feature: ga4-dynamic-masters, Property 11`
    - **Validates: Requirements 4.4**

  - [ ]* 6.5 Write property test — edit modal pre-populates all fields (Property 12)
    - **Property 12: Edit modal pre-populates all fields from record**
    - Use `fast-check`: generate arbitrary `Ga4Master` records; call the edit-open path; assert `form.type`, `form.name`, `form.value`, and `form.isActive` equal the record's exact values
    - Tag: `// Feature: ga4-dynamic-masters, Property 12`
    - **Validates: Requirements 4.8**

  - [ ]* 6.6 Write property test — toast type matches API outcome (Property 13)
    - **Property 13: Successful API operations show success toast; failures show error toast**
    - Use `fast-check`: simulate 2xx and non-2xx/network outcomes for create, update, and delete; assert `toastType === 'success'` on success and `toastType === 'error'` on failure — never inverted
    - Tag: `// Feature: ga4-dynamic-masters, Property 13`
    - **Validates: Requirements 4.14, 4.15**


- [ ] 7. Rewrite `Ga4MastersComponent` HTML template
  - [~] 7.1 Fully rewrite `src/app/ga4-pages/ga4-pages.component.html`
    - Remove all routing-page HTML (panel/parent/permissions fields, `routing-pages-container`)
    - Filter bar: `VmsSelectComponent` for Type (options `typeFilterOptions`), `VmsInputComponent` for Name, Reset and Add buttons (Add guarded by `*ngIf="editAccess"`)
    - `VmsTableComponent` with columns `Type | Name | Value | Status (badge)`, `[loading]="isLoading"`, `[options]="tableActions"`
    - `VmsPaginationComponent` bound to `paginator`
    - Add/Edit `VmsModalComponent` with 4 fields: Type dropdown, Name input, Value input, Status toggle; inline error `<span>` for `formErrors.type` and `formErrors.name`; Save (guarded by `*ngIf="editAccess"`) and Cancel buttons
    - Confirm-delete `VmsModalComponent` showing the target record's name; Delete and Cancel buttons
    - `VmsToastComponent` for success/error feedback
    - _Requirements: 4.1, 4.4, 4.5, 4.6, 4.7, 4.8, 4.11, 4.12, 4.14, 4.15_

- [x] 8. Checkpoint — management page complete
  - Confirm `Ga4MastersComponent` renders at selector `app-ga4-masters`, filter/pagination/CRUD flows work end-to-end with toast feedback. Ask the user if questions arise before updating the analytics component.


- [ ] 9. Update `AnalyticsComponent` TypeScript
  - [~] 9.1 Add masters state and implement `loadMastersForModal` in `analytics.component.ts`
    - Add `import { forkJoin } from 'rxjs';`; remove `import { GA4_EVENT_TYPES, Ga4EventType } from './ga4-events.config'`
    - Add state: `isMastersLoading = false`, `mastersLoadError = ''`, `masterParameters: { id: string; itemName: string }[] = []`, `masterEvents: { id: string; itemName: string }[] = []`, `selectedParameterOption: { id: string; itemName: string } | null = null`, `selectedEventOption: { id: string; itemName: string } | null = null`, `parameterStaleWarning = ''`, `eventStaleWarning = ''`
    - Remove: `eventTypes: Ga4EventType[]`, `get eventTypeOptions()`, the existing `get selectedEventOption()` getter
    - Implement `loadMastersForModal(mode: 'add' | 'edit', existingParam?: Ga4Parameter)`:
      - Set `isMastersLoading = true`; use `forkJoin` to call `GET /api/ga4-masters?type=parameter&isActive=true` and `GET /api/ga4-masters?type=event&isActive=true` in parallel
      - On success: map `data.items` → `{ id: master._id, itemName: master.name }`; set `masterParameters` and `masterEvents`
      - In `'edit'` mode: match `existingParam.parameter` against each master's `value` field; if found set `selectedParameterOption`; if not found leave null and set `parameterStaleWarning`; same for `existingParam.event` → `selectedEventOption` / `eventStaleWarning`
      - On any error: set `mastersLoadError`; show error toast; do NOT open the modal (return early without setting `isParameterModalVisible = true`)
      - Always set `isMastersLoading = false` in the finally/complete path
    - Update `openAddParameterModal(tagIndex)`: call `loadMastersForModal('add')` and open modal only after successful fetch; reset form data and errors; clear `selectedParameterOption` and `selectedEventOption`
    - Update `openEditParameterModal(tagIndex, paramIndex)`: call `loadMastersForModal('edit', param)` and open modal only after successful fetch; populate `parameterFormData` from the existing param
    - _Requirements: 5.1, 5.2, 5.3, 5.8, 5.9, 5.11, 5.12, 6.1, 6.2, 6.3, 6.4, 6.5_

  - [ ]* 9.2 Write property test — opening modal fetches both master types (Property 14)
    - **Property 14: Opening Parameter modal fetches both master types**
    - Use `fast-check`: generate arbitrary tag indices; spy on `ApiService.get`; call `loadMastersForModal`; assert exactly one `?type=parameter` call and one `?type=event` call were made regardless of mode
    - Tag: `// Feature: ga4-dynamic-masters, Property 14`
    - **Validates: Requirements 5.1, 5.2**

  - [~] 9.3 Implement `onParameterSelected`, update `onEventSelected`, `validateParameterForm`, and `saveParameter`
    - `onParameterSelected(option)`: atomically set `parameterFormData.name = option.itemName` AND `parameterFormData.parameter = option.id` in the same synchronous block; set `selectedParameterOption = option`; clear `parameterStaleWarning`
    - `onEventSelected(option)`: set `parameterFormData.event = option.id`; set `selectedEventOption = option`; clear `eventStaleWarning`
    - `validateParameterForm()`: validate only `parameterFormData.parameter` (non-empty) and `parameterFormData.event` (non-empty); remove all name/parameter-key text-input validations from `parameterFormErrors`
    - `saveParameter()`: build `Ga4Parameter` using `parameterFormData.name` (set by `onParameterSelected`), `parameterFormData.parameter`, and `parameterFormData.event` — do not free-text sanitize these, they come from master lookups
    - _Requirements: 5.4, 5.5, 5.6, 5.7, 5.10_

  - [ ]* 9.4 Write property test — parameter selection is atomic (Property 15)
    - **Property 15: Parameter selection updates name and parameter atomically**
    - Use `fast-check`: generate arbitrary master parameter records; call `onParameterSelected`; assert `parameterFormData.name === master.itemName` AND `parameterFormData.parameter === master.id` after the same call — never mismatched between calls
    - Tag: `// Feature: ga4-dynamic-masters, Property 15`
    - **Validates: Requirements 5.6, 5.10**

  - [ ]* 9.5 Write property test — saved parameter reflects master field values (Property 16)
    - **Property 16: Saved parameter reflects master field values**
    - Use `fast-check`: generate arbitrary `(masterParam, masterEvent)` pairs; simulate `onParameterSelected` + `onEventSelected` + `saveParameter`; assert the resulting `Ga4Parameter` has `name === masterParam.itemName`, `parameter === masterParam.id`, `event === masterEvent.id`
    - Tag: `// Feature: ga4-dynamic-masters, Property 16`
    - **Validates: Requirements 5.6, 5.7**

  - [ ]* 9.6 Write property test — edit modal pre-selects by value match (Property 17)
    - **Property 17: Edit modal pre-selects dropdown by master value match**
    - Use `fast-check`: generate arbitrary `Ga4Parameter` records and masters lists with a matching entry; call `loadMastersForModal('edit', param)`; assert `selectedParameterOption` matches the master whose underlying `value === param.parameter` and `selectedEventOption` matches the master whose `value === param.event`
    - Tag: `// Feature: ga4-dynamic-masters, Property 17`
    - **Validates: Requirements 6.1, 6.2**


- [x] 10. Update `AnalyticsComponent` HTML template
  - [x] 10.1 Update the parameter modal in `analytics.component.html`
    - Remove the `vms-field-group` for "Parameter Name" (text input bound to `parameterFormData.name`)
    - Remove the `vms-field-group` for "Parameter Key" (text input bound to `parameterFormData.parameter`)
    - Add `vms-field-group` for **Parameter** (dropdown): `VmsSelectComponent` with `[options]="masterParameters"`, `[selected]="selectedParameterOption"`, `(selectionChange)="onParameterSelected($event)"`, `[disabled]="isMastersLoading || masterParameters.length === 0 || parameterModalMode === 'view'"`; error span for `parameterFormErrors.parameter`; warning span `*ngIf="parameterStaleWarning"` showing the stale value message
    - Update the **Event** `vms-field-group`: replace `[options]="eventTypeOptions"` with `[options]="masterEvents"`; keep `(selectionChange)="onEventSelected($event)"`; `[disabled]="isMastersLoading || masterEvents.length === 0 || parameterModalMode === 'view'"`; add warning span `*ngIf="eventStaleWarning"`
    - Add loading block `*ngIf="isMastersLoading"`: show `vms-spinner` in place of form fields; wrap all form field groups in `*ngIf="!isMastersLoading"`
    - Update Save `vms-button`: `[disabled]="isSaving || isMastersLoading || !!mastersLoadError || !!parameterStaleWarning || !!eventStaleWarning || masterParameters.length === 0 || masterEvents.length === 0"`
    - Keep Status toggle visible only in edit mode (`*ngIf="parameterModalMode !== 'add'"`) — no change needed
    - _Requirements: 5.4, 5.5, 5.9, 5.11, 5.12, 6.3, 6.4_

- [x] 11. Final checkpoint — full feature complete
  - Run the Angular build; confirm zero TypeScript errors. Confirm `GA4_EVENT_TYPES` is no longer imported in `analytics.component.ts`. Confirm the Parameter modal shows Parameter and Event dropdowns with no free-text inputs. Ensure all property tests pass. Ask the user if any questions arise.

---

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; all non-starred tasks are required
- Property tests live in `server/tests/` using the project's test runner (Jest/Vitest) with `fast-check`; each property runs a minimum of 100 iterations
- Each property test file should have the tag `// Feature: ga4-dynamic-masters, Property N: <property text>` above the relevant `it/test` block
- All backend handlers follow the `{ status: true/false, data/message }` response shape used throughout the project
- The `Ga4Parameter` interface shape is **unchanged** — only the derivation of `name`, `parameter`, and `event` changes (master dropdown selection instead of free-text inputs)
- `adminLogsPlugin` is applied via the schema plugin; call `.logs(...)` after save/update/delete in the controller following the pattern in existing controllers
- `buildQueryParams()` in `Ga4MastersComponent` must be a pure, synchronously-testable helper that reads from `this.filters` and `this.paginator`
- The `list` endpoint serves both the management page (no `isActive` filter — returns all records) and the analytics dropdown (pass `?isActive=true` — returns only active records); the controller should apply the `isActive` filter only when that query param is explicitly provided

---

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.1"] },
    { "id": 3, "tasks": ["3.2", "3.3", "3.4", "3.5"] },
    { "id": 4, "tasks": ["3.6", "3.7"] },
    { "id": 5, "tasks": ["3.8", "3.9"] },
    { "id": 6, "tasks": ["3.10", "4.1"] },
    { "id": 7, "tasks": ["4.2"] },
    { "id": 8, "tasks": ["6.1", "7.1"] },
    { "id": 9, "tasks": ["6.2", "6.3", "6.4", "6.5", "6.6", "9.1"] },
    { "id": 10, "tasks": ["9.2", "9.3"] },
    { "id": 11, "tasks": ["9.4", "9.5", "9.6", "10.1"] }
  ]
}
```
