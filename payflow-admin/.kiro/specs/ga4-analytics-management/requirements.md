# Requirements Document

## Introduction

This feature introduces a dedicated GA4 Analytics tab within the merchant edit panel of the VMS Admin application. It replaces the existing commented-out GA4 implementation in the Other Settings page with a proper, standalone Analytics tab. The feature allows administrators to manage multiple Google Analytics 4 tracking tags per merchant, configure event parameters for each tag individually, and control their active/inactive status. The implementation spans the full stack: Angular 19 frontend component, Node.js/Express backend API endpoints, and MongoDB schema updates.

## Glossary

- **Admin_Panel**: The VMS Angular 19 admin application used by administrators to manage merchants
- **Analytics_Tab**: A new tab added to the merchant edit panel for managing GA4 analytics configurations
- **GA4_Tag**: A Google Analytics 4 measurement tag identified by a name and a Google Tag ID (format: G-XXXXXXXXXX)
- **Tag_Accordion**: A collapsible UI element displaying a single GA4 tag's summary and its associated parameters
- **Parameter**: A custom event parameter configured within a GA4 tag, consisting of a name, parameter key, event type, and active status
- **Event_Type**: A predefined analytics event category stored in a config.ts file as a JSON array of selectable options
- **Merchant_Schema**: The MongoDB Mongoose schema definition for the merchant collection in the backend
- **API_Service**: The Angular HTTP service used to communicate with the backend Express API

## Requirements

### Requirement 1: Analytics Tab Integration

**User Story:** As an admin, I want a dedicated Analytics tab in the merchant edit panel, so that I can manage GA4 tracking configurations separately from other settings.

#### Acceptance Criteria

1. THE Admin_Panel SHALL display an "Analytics" tab in the merchant edit panel tab navigation, positioned after the existing "Notifications" tab
2. WHEN the Analytics tab is selected, THE Admin_Panel SHALL render the GA4 Analytics management component displaying the GA4 tag list and GA4 property manager sections for the current merchant
3. THE Admin_Panel SHALL remove all commented-out GA4 code (GA4 Analytics Settings section, GA4 Property Manager section, and associated modals) from the Other Settings component
4. WHEN the Analytics tab is activated, THE Admin_Panel SHALL retrieve the existing GA4 tag configurations from the backend and display them within 5 seconds
5. IF the backend request to load GA4 tag configurations fails, THEN THE Admin_Panel SHALL display an error message indicating the data could not be loaded, and SHALL retain the tab in a usable state allowing the admin to retry
6. WHILE the GA4 tag configurations are being loaded from the backend, THE Admin_Panel SHALL display a loading indicator within the Analytics tab content area

### Requirement 2: GA4 Tag Creation

**User Story:** As an admin, I want to add new GA4 tracking tags for a merchant, so that I can configure multiple analytics tracking identifiers.

#### Acceptance Criteria

1. THE Analytics_Tab SHALL display an "Add New Tag" button
2. WHEN the "Add New Tag" button is clicked, THE Admin_Panel SHALL display a modal containing a tag name input field, a Google Tag ID input field, a "Save" button, and a "Cancel" button
3. WHEN a valid tag name and Google Tag ID are submitted via the "Save" button, THE Admin_Panel SHALL add the new tag to the tag list and persist the change via the backend API
4. IF the tag name is empty or exceeds 50 characters, THEN THE Admin_Panel SHALL display a validation error message indicating the tag name must be between 1 and 50 characters
5. IF the Google Tag ID does not match the format G- followed by 1 to 28 alphanumeric characters (total maximum 30 characters), THEN THE Admin_Panel SHALL display a validation error message indicating the required format
6. IF the Google Tag ID field is empty, THEN THE Admin_Panel SHALL display a validation error message indicating the Google Tag ID is required
7. IF the backend API call to persist the new tag fails, THEN THE Admin_Panel SHALL display an error notification and retain the modal with the entered data so the admin can retry
8. WHEN the "Cancel" button in the modal is clicked, THE Admin_Panel SHALL close the modal without saving and discard any entered data

### Requirement 3: GA4 Tag List Display

**User Story:** As an admin, I want to see all configured GA4 tags listed as accordions, so that I can quickly review and manage each tag.

#### Acceptance Criteria

1. THE Analytics_Tab SHALL display each configured GA4 tag as an individually collapsible accordion element, where multiple accordions may be expanded simultaneously
2. WHILE a Tag_Accordion is in the collapsed state, THE Tag_Accordion SHALL display the tag label (up to 50 characters), Google Tag ID (format G-XXXXXXXXXX), and an active/inactive toggle switch
3. WHILE a Tag_Accordion is in the expanded state, THE Tag_Accordion SHALL display a table of configured parameters showing parameter name, parameter value, and active status columns, along with an "Add Parameter" button
4. WHEN the active/inactive toggle is changed, THE Admin_Panel SHALL update the tag's active status and persist the change via the backend API within 5 seconds
5. IF the backend API call to persist the toggle change fails, THEN THE Admin_Panel SHALL revert the toggle to its previous state and display an error message indicating the status change could not be saved
6. IF zero GA4 tags are configured, THEN THE Analytics_Tab SHALL display an empty state message indicating no tags have been added

### Requirement 4: GA4 Tag Deletion

**User Story:** As an admin, I want to delete a GA4 tag, so that I can remove tracking tags that are no longer needed.

#### Acceptance Criteria

1. THE Tag_Accordion SHALL display a delete action for each GA4 tag, visible in both collapsed and expanded states
2. WHEN the delete action is triggered, THE Admin_Panel SHALL display a confirmation modal that identifies the tag name being deleted
3. WHEN the deletion is confirmed, THE Admin_Panel SHALL remove the tag and all its associated parameters from the displayed list and persist the change via the backend API
4. WHEN the deletion is cancelled, THE Admin_Panel SHALL close the confirmation modal without making changes to the tag or its parameters
5. IF the backend API deletion fails, THEN THE Admin_Panel SHALL retain the tag in the list, close the confirmation modal, and display an error message indicating the deletion was unsuccessful

### Requirement 5: Parameter Management within a Tag

**User Story:** As an admin, I want to add, view, edit, and delete event parameters within each GA4 tag, so that I can configure detailed tracking behavior per tag.

#### Acceptance Criteria

1. WHILE a Tag_Accordion is expanded, THE Tag_Accordion SHALL display a parameters table with columns: Name, Parameter, Event, Active Status, and Actions (Edit, Delete, View)
2. WHILE a Tag_Accordion is expanded AND the tag has no parameters, THE Tag_Accordion SHALL display an empty-state message indicating no parameters have been added
3. THE Tag_Accordion SHALL display an "Add Parameter" button above the parameters table
4. WHEN the "Add Parameter" button is clicked, THE Admin_Panel SHALL display a modal with fields: name (text input, maximum 100 characters), parameter key (text input, maximum 100 characters), event (dropdown populated from config.ts), isActive (toggle defaulting to active), and Save/Cancel buttons
5. WHEN valid parameter data is submitted via the modal, THE Admin_Panel SHALL add the parameter to the tag's parameter list, persist the change via the backend API, and display a success notification
6. IF the backend API returns an error when saving a parameter, THEN THE Admin_Panel SHALL display an error notification indicating the save failed and retain the modal with the entered data
7. WHEN the Edit action is clicked for a parameter, THE Admin_Panel SHALL display the parameter modal pre-populated with existing values for modification
8. WHEN the Delete action is clicked for a parameter, THE Admin_Panel SHALL display a confirmation modal stating the parameter name before removing the parameter
9. WHEN the admin confirms deletion in the confirmation modal, THE Admin_Panel SHALL remove the parameter from the tag's parameter list and persist the change via the backend API
10. WHEN the View action is clicked for a parameter, THE Admin_Panel SHALL display the parameter details in a read-only modal with all fields (name, parameter key, event, isActive) visible but non-editable
11. IF the parameter name field is empty or exceeds 100 characters, THEN THE Admin_Panel SHALL display a validation error adjacent to the name field and prevent submission
12. IF the parameter key field is empty or exceeds 100 characters, THEN THE Admin_Panel SHALL display a validation error adjacent to the parameter key field and prevent submission
13. IF the event dropdown has no selection, THEN THE Admin_Panel SHALL display a validation error adjacent to the event dropdown and prevent submission

### Requirement 6: Event Type Configuration

**User Story:** As an admin, I want event types to be loaded from a configuration file, so that the available event options are centrally managed and easily extensible.

#### Acceptance Criteria

1. THE Admin_Panel SHALL store available event types in a config.ts file as an exported TypeScript array, where each entry contains a display label (maximum 60 characters) and a value identifier (maximum 40 characters, lowercase alphanumeric with underscores only)
2. WHEN the "Add Parameter" or "Edit Parameter" modal is opened, THE Admin_Panel SHALL populate the event dropdown with all entries from the config.ts array, displayed in the same order as defined in the file
3. THE config.ts file SHALL contain a minimum set of GA4 event types: page_view, purchase, add_to_cart, begin_checkout, login, sign_up, and view_item, with the array supporting a maximum of 200 entries
4. WHEN a new event type entry is added to the config.ts array, THE Admin_Panel SHALL display the new entry in the event dropdown without requiring changes to any other file
5. IF the config.ts array is empty or contains entries with missing label or value fields, THEN THE Admin_Panel SHALL display the dropdown in a disabled state with a placeholder indicating that no event types are available

### Requirement 7: Backend Schema and API

**User Story:** As a developer, I want proper database schema definitions and API endpoints for GA4 analytics data, so that the tag and parameter configurations are stored and retrieved reliably.

#### Acceptance Criteria

1. THE Merchant_Schema SHALL define a ga4Tags field as an array (maximum 20 elements) of objects with properties: uuid (String, required), name (String, required, max 50 characters), tag (String, required, max 30 characters), isActive (Boolean, default true), and parameters (Array of parameter objects, maximum 30 elements per tag)
2. THE Merchant_Schema SHALL define each parameter object within ga4Tags with properties: uuid (String, required), name (String, required, max 50 characters), parameter (String, required, max 100 characters), event (String, required, max 100 characters), and isActive (Boolean, default true)
3. WHEN a GET request is received with a valid merchant ID, THE API_Service SHALL return the ga4Tags array for that merchant within 2 seconds
4. IF a GET request is received with a merchant ID that does not match any existing merchant, THEN THE API_Service SHALL return an error response indicating the merchant was not found
5. WHEN a PUT request is received with a valid merchant ID and a well-formed ga4Tags payload, THE API_Service SHALL persist the updated ga4Tags array and return the saved configuration within 2 seconds
6. IF a PUT request is received with a ga4Tags payload that fails schema validation (missing required fields, exceeds character limits, or exceeds maximum array sizes), THEN THE API_Service SHALL reject the request with an error response indicating the validation failure without modifying existing data
7. THE Merchant_Schema SHALL remove the legacy ga4MeasurementId and ga4Properties fields when the ga4Tags field is added to the schema

### Requirement 8: Data Persistence and Save Behavior

**User Story:** As an admin, I want changes to GA4 tags and parameters to be saved when I click the Save button on the Analytics tab, so that my configurations are reliably persisted.

#### Acceptance Criteria

1. WHEN the Save button is clicked on the Analytics tab, THE Admin_Panel SHALL send the complete ga4Tags configuration along with the merchant identifier to the backend API
2. WHEN the backend returns a successful response, THE Admin_Panel SHALL display a success toast notification for 3 seconds and reload the persisted data to reflect the saved state
3. IF the backend returns an error response or a response indicating failure, THEN THE Admin_Panel SHALL display an error toast notification for 3 seconds containing the error message returned by the backend
4. WHILE a save operation is in progress, THE Admin_Panel SHALL display a loading indicator and disable the Save button to prevent duplicate submissions
5. IF the save operation does not receive a response within 30 seconds, THEN THE Admin_Panel SHALL cancel the loading state, re-enable the Save button, and display an error toast notification indicating a timeout

### Requirement 9: Legacy Code Removal

**User Story:** As a developer, I want the previous GA4 implementation removed from Other Settings, so that the codebase remains clean and there is no duplicate or dead code.

#### Acceptance Criteria

1. THE Admin_Panel SHALL remove all commented-out GA4 HTML blocks from the other-settings.component.html file, including the "GA4 Analytics Settings" section, the "GA4 Property Manager" section, the "Add GA4 Tag Modal", the "Delete GA4 Tag Confirmation Modal", the "Add GA4 Property Modal", and the "Delete GA4 Property Confirmation Modal"
2. THE Admin_Panel SHALL remove the following GA4-related TypeScript members from the other-settings.component.ts file: the properties isAddGaTagModal, isDeleteGaTagModal, newGaTagValue, newGaTagLabel, deleteGaTagIndex, isAddGaPropertyModal, isDeleteGaPropertyModal, newGaPropertyName, newGaPropertyParam, and deleteGaPropertyIndex; and the methods openAddGaTagModal, closeAddGaTagModal, saveGaTag, openDeleteGaTagModal, closeDeleteGaTagModal, confirmDeleteGaTag, openAddGaPropertyModal, closeAddGaPropertyModal, saveGaProperty, openDeleteGaPropertyModal, closeDeleteGaPropertyModal, and confirmDeleteGaProperty
3. THE Admin_Panel SHALL remove the enableGaMeasurement, ga4MeasurementId, and ga4Properties fields from the Customer interface definition, from the customer object initialization, and from the GA4 normalization logic within the loadMerchantOtherDetails method
4. THE Admin_Panel SHALL ensure the Other Settings save operation no longer includes enableGaMeasurement, ga4MeasurementId, or ga4Properties in the payload sent to the backend
5. WHEN the legacy GA4 code is removed, THE Admin_Panel SHALL compile without errors and produce no TypeScript compilation warnings related to the removed GA4 references
