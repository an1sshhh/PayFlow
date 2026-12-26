# Requirements Document

## Introduction

This feature introduces a **GA4 Dynamic Masters** management system for the PayFlow admin panel. It has two parts:

1. **GA4 Masters Page** — A new management page (`ga4-pages` component, fully rewritten) where admins can create and maintain a master list of GA4 event types and parameter types. Records are stored in a new `ga4_master` MongoDB collection.

2. **Analytics Panel Integration** — The "Add/Edit Parameter" modal inside the merchant edit analytics component is updated to dynamically load events and parameters from the `ga4_master` collection instead of using a static config file, and the form is simplified from 4 fields to 3 fields.

The feature follows existing backend patterns (Mongoose + Express, `adminLogsPlugin`, `verifyToken` + `resEncrypt`/`reqDecrypt` middleware, `res.send({ status: true/false, data })`) and existing frontend patterns (Angular standalone components, `ApiService`, `VmsTableComponent`, `VmsModalComponent`, etc.).

---

## Glossary

- **GA4_Master**: The new MongoDB collection/model storing GA4 event and parameter master records.
- **GA4_Masters_Page**: The Angular standalone component at `src/app/ga4-pages/` that manages GA4_Master records. Replaces all routing-page logic from the existing clone.
- **GA4_Masters_Controller**: The Express controller in `server/controllers/ga4-masters.controller.js` that handles CRUD for GA4_Master.
- **GA4_Masters_Route**: The Express router at `server/routes/ga4-masters.js` mounted at `/api/ga4-masters`.
- **GA4_Masters_Validator**: The validation utility at `server/utils/ga4-masters-validator.js`.
- **Analytics_Component**: The existing Angular component at `src/app/merchant/components/edit-merchant/components/analytics/analytics.component.ts`.
- **Parameter_Modal**: The "Add Parameter" / "Edit Parameter" modal inside the Analytics_Component.
- **Type**: An enum field on GA4_Master; one of `event` or `parameter`.
- **Admin**: An authenticated admin user interacting with the admin panel.
- **ApiService**: The Angular HTTP service used by all frontend components to communicate with the backend.

---

## Requirements

### Requirement 1: GA4 Master Data Model

**User Story:** As an Admin, I want a dedicated master collection for GA4 events and parameters, so that I can manage them centrally and use them dynamically across the system.

#### Acceptance Criteria

1. THE GA4_Master SHALL store records with fields: `type` (enum: `'event'` | `'parameter'`, required), `name` (string, required, max 100 characters, human-readable label shown in dropdowns), `value` (string, required, max 100 characters, the technical GA4 tracking key stored on the parameter record), `isActive` (boolean, default `true`), and timestamps (`createdAt`, `updatedAt`).
2. THE GA4_Master SHALL apply the `adminLogsPlugin` for audit trail tracking on create, update, and delete operations.
3. THE GA4_Master SHALL enforce a unique index on the combination of `type` and `value` to prevent duplicate value entries within the same type.
4. THE GA4_Master SHALL enforce a unique index on the combination of `type` and `name` to prevent duplicate name entries within the same type.
5. IF a create or update operation violates either unique index, THEN THE GA4_Master SHALL reject the operation, return an error identifying which constraint was violated (`name` or `value`), and SHALL NOT persist any partial data from that operation.
6. WHERE `isActive` is `false` on a GA4_Master record, THE system SHALL NOT return that record in responses intended for dynamic dropdown population (i.e., the `GET /api/ga4-masters?type=event` and `GET /api/ga4-masters?type=parameter` endpoints used by the Analytics_Component).

---

### Requirement 2: GA4 Masters Backend API

**User Story:** As an Admin, I want a dedicated REST API for managing GA4 master records, so that the frontend can perform full CRUD operations.

#### Acceptance Criteria

1. THE GA4_Masters_Route SHALL expose the following endpoints, all protected with `verifyToken`, `resEncrypt`, and `reqDecrypt` middleware:
   - `GET /api/ga4-masters` — list records (supports optional `?type=event` or `?type=parameter` query filter)
   - `POST /api/ga4-masters` — create a new record
   - `PUT /api/ga4-masters/:id` — update an existing record
   - `DELETE /api/ga4-masters/:id` — delete a record

2. WHEN a valid `GET /api/ga4-masters` request is received, THE GA4_Masters_Controller SHALL return a paginated list of GA4_Master records with fields `_id`, `type`, `name`, `value`, `isActive`, `createdAt`, `updatedAt`, respond with `{ status: true, data: { items, pagination } }`, default `page` to 1 and `pageSize` to 20 if not provided, and cap `pageSize` at a maximum of 100.

3. WHERE a `type` query parameter is provided and equals `'event'` or `'parameter'`, THE GA4_Masters_Controller SHALL filter the list to only return records where the `type` field exactly equals the provided value, and SHALL NOT include records of any other type in the response. IF the `type` query parameter is provided but is not `'event'` or `'parameter'`, THEN THE GA4_Masters_Controller SHALL respond with `{ status: false, message: 'type must be event or parameter' }` and HTTP status 400.

4. WHEN a `POST /api/ga4-masters` request is received with a body where `type` is one of `'event'` or `'parameter'`, `name` is a non-empty string of max 100 characters, and `value` is a non-empty string of max 100 characters, THE GA4_Masters_Controller SHALL create a new GA4_Master record and respond with `{ status: true, data: <created record> }`.

5. IF a `POST /api/ga4-masters` request is received with a duplicate `type` + `name` or `type` + `value` combination, THEN THE GA4_Masters_Controller SHALL respond with `{ status: false, message: 'Duplicate entry: name or value already exists for this type' }` and HTTP status 409.

6. WHEN a `PUT /api/ga4-masters/:id` request is received with a body where `type`, `name`, and `value` pass the same validation as POST, THE GA4_Masters_Controller SHALL update the matching GA4_Master record and respond with `{ status: true, data: <updated record> }`.

7. IF a `PUT /api/ga4-masters/:id` request introduces a duplicate `type` + `name` or `type` + `value` combination (excluding the record being updated), THEN THE GA4_Masters_Controller SHALL respond with `{ status: false, message: 'Duplicate entry: name or value already exists for this type' }` and HTTP status 409.

8. IF a `PUT /api/ga4-masters/:id` request targets a non-existent record, THEN THE GA4_Masters_Controller SHALL respond with `{ status: false, message: 'Record not found' }` and HTTP status 404.

9. WHEN a `DELETE /api/ga4-masters/:id` request is received, THE GA4_Masters_Controller SHALL delete the matching GA4_Master record and respond with `{ status: true, message: 'Record deleted successfully' }`.

10. IF a `DELETE /api/ga4-masters/:id` request targets a non-existent record, THEN THE GA4_Masters_Controller SHALL respond with `{ status: false, message: 'Record not found' }` and HTTP status 404.

11. THE GA4_Masters_Route SHALL be registered in `server/app.js` at the path prefix `/api/ga4-masters`.

---

### Requirement 3: GA4 Masters Input Validation

**User Story:** As an Admin, I want the API to validate all input before persisting, so that invalid data cannot corrupt the master list.

#### Acceptance Criteria

1. WHEN a `POST` or `PUT` request is received with a `type` field that is missing or is not one of `'event'` or `'parameter'`, THE GA4_Masters_Validator SHALL reject the request and respond with `{ status: false, message: 'type must be event or parameter' }` and HTTP status 400.

2. WHEN a `POST` or `PUT` request is received with a `name` field that is missing, has a trimmed length of zero, or exceeds 100 characters, THE GA4_Masters_Validator SHALL reject the request and respond with `{ status: false, message: 'name is required and must not exceed 100 characters' }` and HTTP status 400.

3. WHEN a `POST` or `PUT` request is received with a `value` field that is missing, has a trimmed length of zero, or exceeds 100 characters, THE GA4_Masters_Validator SHALL reject the request and respond with `{ status: false, message: 'value is required and must not exceed 100 characters' }` and HTTP status 400.

4. IF a `DELETE` request is received without a valid MongoDB ObjectId as `:id`, THEN THE GA4_Masters_Controller SHALL respond with `{ status: false, message: 'Invalid ID format' }` and HTTP status 400.

---

### Requirement 4: GA4 Masters Management Page

**User Story:** As an Admin, I want a dedicated management page to view, add, edit, and delete GA4 master records, so that I can maintain the master list without touching code.

#### Acceptance Criteria

1. THE GA4_Masters_Page SHALL display a filter bar with a **Type dropdown** (`All`, `Event`, `Parameter`) and a **Name** text search input, plus Reset and Add buttons.

2. WHEN the Search button is clicked (or a filter field triggers search), THE GA4_Masters_Page SHALL re-fetch and display only matching records from the backend using the current Type and Name filter values.

3. WHEN the Reset button is clicked, THE GA4_Masters_Page SHALL clear all filter values and reload the full unfiltered list.

4. THE GA4_Masters_Page SHALL display records in a `VmsTableComponent` with columns: `Type`, `Name`, `Value`, and `Status` (badge).

5. THE GA4_Masters_Page SHALL support pagination via `VmsPaginationComponent`, fetching the correct page on page change.

6. WHILE records are being fetched, THE GA4_Masters_Page SHALL display a loading state on the table.

7. WHEN the Add button is clicked and the user has Edit access, THE GA4_Masters_Page SHALL open an Add modal with 4 fields: **Type** (dropdown: Event/Parameter), **Name** (text), **Value** (text), and **Status** (Active/Inactive toggle, defaulting to Active).

8. WHEN the Edit action is triggered on a table row and the user has Edit access, THE GA4_Masters_Page SHALL open the Edit modal pre-populated with the record's current values.

9. WHEN the Save button is clicked in the Add or Edit modal with valid data and the API call succeeds, THE GA4_Masters_Page SHALL close the modal and refresh the table.

10. IF the API call fails after the Save button is clicked in the Add or Edit modal, THEN THE GA4_Masters_Page SHALL keep the modal open and SHALL NOT refresh the table.

11. IF the Save button is clicked in the Add or Edit modal with a missing **Type** or **Name** field, THEN THE GA4_Masters_Page SHALL display inline validation error messages next to the failing fields and keep the modal open.

12. WHEN the Delete action is triggered on a table row and the user has Delete access, THE GA4_Masters_Page SHALL display a confirmation prompt before calling the delete API endpoint; on confirmed success, the table SHALL refresh; IF the API call fails, THEN the table SHALL NOT refresh.

13. THE GA4_Masters_Page SHALL call `SimpleAccessService.getData('Masters', 'GA4 Masters')` to determine `editAccess` and `deleteAccess`, and SHALL hide or disable the Add, Edit, and Delete controls when the respective access is not granted.

14. WHEN an API operation succeeds, THE GA4_Masters_Page SHALL display a success toast via `VmsToastComponent`.

15. WHEN an API operation fails, THE GA4_Masters_Page SHALL display an error toast via `VmsToastComponent`.

16. THE GA4_Masters_Page selector SHALL be `app-ga4-masters` and the component class SHALL be `Ga4MastersComponent`. All routing-page-specific code (references to `permission_master`, `routing-pages`, panel/parent/permission logic) SHALL be removed.

---

### Requirement 5: Analytics Component — Dynamic Masters Integration

**User Story:** As an Admin, I want the "Add/Edit Parameter" modal in the merchant analytics panel to load event and parameter options dynamically from the GA4 Masters, so that changes to the master list are reflected immediately without code deployments.

#### Acceptance Criteria

1. WHEN the Parameter modal is opened in add or edit mode, THE Analytics_Component SHALL fetch all active `parameter` type records from `GET /api/ga4-masters?type=parameter` and populate a **Parameter dropdown**.

2. WHEN the Parameter modal is opened in add or edit mode, THE Analytics_Component SHALL fetch all active `event` type records from `GET /api/ga4-masters?type=event` and populate an **Event dropdown**.

3. THE Analytics_Component SHALL replace the static `GA4_EVENT_TYPES` import from `ga4-events.config.ts` with live API calls; the static config SHALL no longer be used for populating the event dropdown.

4. THE Parameter_Modal SHALL contain exactly 3 fields: **Parameter** (dropdown, required), **Event** (dropdown, required), and **Status** (Active/Inactive toggle, visible only in edit mode and hidden in add mode).

5. THE Analytics_Component SHALL remove the **Parameter Name** text input field and the **Parameter Key** text input field from the Parameter_Modal.

6. WHEN a Parameter record is saved in add or edit mode, THE Analytics_Component SHALL store `name` as the selected master Parameter record's `name` field and `parameter` as the selected master Parameter record's `value` field, preserving the existing `Ga4Parameter` interface shape.

7. WHEN a Parameter record is saved in add or edit mode, THE Analytics_Component SHALL store `event` as the selected event master record's `value` field, preserving the existing `Ga4Parameter` interface shape.

8. IF either `GET /api/ga4-masters?type=parameter` or `GET /api/ga4-masters?type=event` request fails (network error, timeout, or non-2xx response), THEN THE Analytics_Component SHALL display an error toast with a retry action and SHALL NOT open the modal until the user triggers a retry that succeeds.

9. WHILE the masters data is being fetched on modal open, THE Analytics_Component SHALL display a loading indicator in place of the modal content and SHALL disable the Save button; on successful fetch the loading indicator SHALL be replaced by the populated form fields.

10. WHEN the Parameter dropdown selection changes, THE Analytics_Component SHALL update both `parameterFormData.name` (master's `name`) and `parameterFormData.parameter` (master's `value`) simultaneously.

11. IF the fetched masters list for a given type contains zero active records, THEN THE Analytics_Component SHALL render that dropdown in a disabled state with a placeholder message indicating no options are available, and SHALL disable the Save button.

12. IF the previously saved `parameter` or `event` value on an existing record no longer matches any entry in the freshly fetched master list, THEN THE Analytics_Component SHALL render the corresponding dropdown with a placeholder indicating the configured value is no longer available and SHALL disable the Save button until the user selects a valid replacement.

---

### Requirement 6: Analytics Component — Edit Mode Pre-population

**User Story:** As an Admin, I want the Edit Parameter modal to pre-select the correct dropdown values from the master list, so that I can see and update existing parameter configurations accurately.

#### Acceptance Criteria

1. WHEN the Edit Parameter modal is opened for an existing `Ga4Parameter` record, THE Analytics_Component SHALL pre-select the Parameter dropdown item whose `value` field matches the existing `param.parameter` field.

2. WHEN the Edit Parameter modal is opened for an existing `Ga4Parameter` record, THE Analytics_Component SHALL pre-select the Event dropdown item whose `value` field matches the existing `param.event` field.

3. IF the existing `param.parameter` value does not match any entry in the fetched masters list, THEN THE Analytics_Component SHALL leave the Parameter dropdown unselected and SHALL display a warning message inside the modal identifying the previously configured value and stating it is no longer in the master list. This check SHALL occur only when the Edit Parameter modal is opened.

4. IF the existing `param.event` value does not match any entry in the fetched masters list, THEN THE Analytics_Component SHALL leave the Event dropdown unselected and SHALL display a warning message inside the modal identifying the previously configured value and stating it is no longer in the master list. This check SHALL occur only when the Edit Parameter modal is opened.

5. IF the masters fetch fails when opening the Edit Parameter modal, THEN THE Analytics_Component SHALL disable both the Parameter and Event dropdowns and SHALL display an error message inside the modal; the Save button SHALL be disabled until a successful retry.
