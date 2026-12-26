/**
 * Property-Based Tests for Parameter Validation
 * Feature: ga4-analytics-management
 *
 * Property 5: Valid parameter creation preserves data
 * Property 6: Invalid parameter input is rejected
 *
 * Validates: Requirements 5.5, 5.11, 5.12, 5.13
 */

import fc from 'fast-check';
import { AnalyticsComponent, Ga4Tag, Ga4Parameter } from '../analytics.component';
import { GA4_EVENT_TYPES } from '../ga4-events.config';

/**
 * Helper: Create a fresh AnalyticsComponent instance with minimal setup.
 * We bypass Angular DI since we only test pure validation/CRUD logic.
 */
function createComponent(): AnalyticsComponent {
  const component = Object.create(AnalyticsComponent.prototype) as AnalyticsComponent;

  // Initialize required state
  component.ga4Tags = [];
  component.merchantId = 'test-merchant-id';
  component.isLoading = false;
  component.isSaving = false;
  component.errorMessage = '';
  component.showToast = false;
  component.toastMessage = '';
  component.toastType = 'success';

  // Tag modal state
  component.isAddTagModalVisible = false;
  component.isEditTagMode = false;
  component.editingTagIndex = -1;
  component.tagFormData = { name: '', tag: '' };
  component.tagFormErrors = { name: '', tag: '' };

  // Parameter modal state
  component.isParameterModalVisible = false;
  component.parameterModalMode = 'add';
  component.editingParamTagIndex = -1;
  component.editingParamIndex = -1;
  component.parameterFormData = { name: '', parameter: '', event: '', isActive: true };
  component.parameterFormErrors = { name: '', parameter: '', event: '' };

  // Mock the private cdr (ChangeDetectorRef) - we only need detectChanges to not throw
  (component as any).cdr = { detectChanges: () => {} };

  // Mock the apiService to prevent actual HTTP calls during save()
  (component as any).apiService = {
    put: () => ({ subscribe: () => {} }),
    get: () => ({ subscribe: () => {} }),
  };

  // Mock API_URL
  component.API_URL = 'http://localhost:3000';

  return component;
}

/**
 * Helper: Create a tag with an empty parameters array to use for parameter addition tests.
 */
function createEmptyTag(): Ga4Tag {
  return {
    uuid: crypto.randomUUID(),
    name: 'Test Tag',
    tag: 'G-ABC123',
    isActive: true,
    parameters: [],
  };
}

/**
 * Helper: Create a tag with existing parameters for array-unchanged assertions.
 */
function createTagWithParameters(params: Ga4Parameter[]): Ga4Tag {
  return {
    uuid: crypto.randomUUID(),
    name: 'Test Tag',
    tag: 'G-ABC123',
    isActive: true,
    parameters: [...params],
  };
}

// --- Arbitraries (Generators) ---

/** Generate a valid parameter name (1-100 chars, no HTML tags) */
const validParamName = (): fc.Arbitrary<string> =>
  fc.string({ minLength: 1, maxLength: 100 }).filter(
    (s) => s.replace(/<[^>]*>/g, '').length >= 1 && s.replace(/<[^>]*>/g, '').length <= 100
  );

/** Generate a valid parameter key (1-100 chars, no HTML tags) */
const validParamKey = (): fc.Arbitrary<string> =>
  fc.string({ minLength: 1, maxLength: 100 }).filter(
    (s) => s.replace(/<[^>]*>/g, '').length >= 1 && s.replace(/<[^>]*>/g, '').length <= 100
  );

/** Generate a valid event selection from the config */
const validEventSelection = (): fc.Arbitrary<string> =>
  fc.constantFrom(...GA4_EVENT_TYPES.map((e) => e.value));

/** Generate an empty string */
const emptyString = (): fc.Arbitrary<string> => fc.constant('');

/** Generate a string exceeding 100 characters (after sanitization) */
const tooLongString = (): fc.Arbitrary<string> =>
  fc.string({ minLength: 101, maxLength: 150 }).filter(
    (s) => s.replace(/<[^>]*>/g, '').length > 100
  );

/** Generate an invalid (empty) event selection */
const emptyEventSelection = (): fc.Arbitrary<string> => fc.constant('');

// --- Property 5 Tests ---

describe('Feature: ga4-analytics-management, Property 5: Valid parameter creation preserves data', () => {
  /**
   * Property 5: For any valid parameter name (1-100 characters), valid parameter key
   * (1-100 characters), and a valid event selection from the config, adding the parameter
   * to a tag's parameters array should result in the array containing a new entry with
   * those exact field values, and the parameters array length should increase by one.
   *
   * **Validates: Requirements 5.5**
   */
  it('should add parameter with exact field values and increment array length', () => {
    fc.assert(
      fc.property(
        validParamName(),
        validParamKey(),
        validEventSelection(),
        fc.boolean(),
        (name, paramKey, event, isActive) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          const initialLength = tag.parameters.length;

          // Set up the parameter form for add mode
          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          // Call saveParameter
          component.saveParameter();

          // The parameters array length should increase by one
          expect(tag.parameters.length).toBe(initialLength + 1);

          // The last added parameter should have the sanitized field values
          const addedParam = tag.parameters[tag.parameters.length - 1];
          const sanitizedName = name.replace(/<[^>]*>/g, '');
          const sanitizedKey = paramKey.replace(/<[^>]*>/g, '');

          expect(addedParam.name).toBe(sanitizedName);
          expect(addedParam.parameter).toBe(sanitizedKey);
          expect(addedParam.event).toBe(event);
          expect(addedParam.isActive).toBe(isActive);
          expect(addedParam.uuid).toBeDefined();
          expect(addedParam.uuid.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve existing parameters when adding a new one', () => {
    fc.assert(
      fc.property(
        validParamName(),
        validParamKey(),
        validEventSelection(),
        (name, paramKey, event) => {
          const component = createComponent();

          // Create tag with pre-existing parameters
          const existingParam: Ga4Parameter = {
            uuid: crypto.randomUUID(),
            name: 'Existing Param',
            parameter: 'existing_key',
            event: 'page_view',
            isActive: true,
          };
          const tag = createTagWithParameters([existingParam]);
          component.ga4Tags = [tag];

          const originalParams = [...tag.parameters];

          // Set up the parameter form for add mode
          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          // Call saveParameter
          component.saveParameter();

          // Existing parameters should be preserved
          expect(tag.parameters.length).toBe(originalParams.length + 1);
          expect(tag.parameters[0].uuid).toBe(existingParam.uuid);
          expect(tag.parameters[0].name).toBe(existingParam.name);
          expect(tag.parameters[0].parameter).toBe(existingParam.parameter);
          expect(tag.parameters[0].event).toBe(existingParam.event);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should generate a unique uuid for each new parameter', () => {
    fc.assert(
      fc.property(
        validParamName(),
        validParamKey(),
        validEventSelection(),
        (name, paramKey, event) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          // Add first parameter
          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;
          component.saveParameter();

          // Add second parameter
          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;
          component.saveParameter();

          // UUIDs should be different
          expect(tag.parameters[0].uuid).not.toBe(tag.parameters[1].uuid);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// --- Property 6 Tests ---

describe('Feature: ga4-analytics-management, Property 6: Invalid parameter input is rejected', () => {
  /**
   * Property 6: For any parameter submission where the name is empty or exceeds 100
   * characters, OR the parameter key is empty or exceeds 100 characters, OR the event
   * dropdown has no selection, the validation function should return an error indicating
   * the specific invalid field, and the parameters array should remain unchanged.
   *
   * **Validates: Requirements 5.11, 5.12, 5.13**
   */
  it('should reject and indicate error when parameter name is empty', () => {
    fc.assert(
      fc.property(
        validParamKey(),
        validEventSelection(),
        (paramKey, event) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          const initialLength = tag.parameters.length;

          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name: '', parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          component.saveParameter();

          // Array should remain unchanged
          expect(tag.parameters.length).toBe(initialLength);
          // Error should indicate the name field
          expect(component.parameterFormErrors.name.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should reject and indicate error when parameter name exceeds 100 characters', () => {
    fc.assert(
      fc.property(
        tooLongString(),
        validParamKey(),
        validEventSelection(),
        (name, paramKey, event) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          const initialLength = tag.parameters.length;

          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          component.saveParameter();

          // Array should remain unchanged
          expect(tag.parameters.length).toBe(initialLength);
          // Error should indicate the name field
          expect(component.parameterFormErrors.name.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should reject and indicate error when parameter key is empty', () => {
    fc.assert(
      fc.property(
        validParamName(),
        validEventSelection(),
        (name, event) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          const initialLength = tag.parameters.length;

          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: '', event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          component.saveParameter();

          // Array should remain unchanged
          expect(tag.parameters.length).toBe(initialLength);
          // Error should indicate the parameter field
          expect(component.parameterFormErrors.parameter.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should reject and indicate error when parameter key exceeds 100 characters', () => {
    fc.assert(
      fc.property(
        validParamName(),
        tooLongString(),
        validEventSelection(),
        (name, paramKey, event) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          const initialLength = tag.parameters.length;

          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          component.saveParameter();

          // Array should remain unchanged
          expect(tag.parameters.length).toBe(initialLength);
          // Error should indicate the parameter field
          expect(component.parameterFormErrors.parameter.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should reject and indicate error when event has no selection', () => {
    fc.assert(
      fc.property(
        validParamName(),
        validParamKey(),
        (name, paramKey) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          const initialLength = tag.parameters.length;

          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event: '', isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          component.saveParameter();

          // Array should remain unchanged
          expect(tag.parameters.length).toBe(initialLength);
          // Error should indicate the event field
          expect(component.parameterFormErrors.event.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should leave existing parameters unchanged when invalid input is submitted', () => {
    fc.assert(
      fc.property(
        fc.oneof(emptyString(), tooLongString()),
        fc.oneof(emptyString(), tooLongString()),
        emptyEventSelection(),
        (name, paramKey, event) => {
          const component = createComponent();

          // Create tag with pre-existing parameters
          const existingParam: Ga4Parameter = {
            uuid: crypto.randomUUID(),
            name: 'Existing Param',
            parameter: 'existing_key',
            event: 'page_view',
            isActive: true,
          };
          const tag = createTagWithParameters([existingParam]);
          component.ga4Tags = [tag];

          const originalParamsCopy = JSON.parse(JSON.stringify(tag.parameters));

          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          component.saveParameter();

          // Array should remain unchanged
          expect(tag.parameters.length).toBe(originalParamsCopy.length);
          expect(tag.parameters[0].uuid).toBe(originalParamsCopy[0].uuid);
          expect(tag.parameters[0].name).toBe(originalParamsCopy[0].name);
          expect(tag.parameters[0].parameter).toBe(originalParamsCopy[0].parameter);
          expect(tag.parameters[0].event).toBe(originalParamsCopy[0].event);
          expect(tag.parameters[0].isActive).toBe(originalParamsCopy[0].isActive);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should indicate multiple invalid fields simultaneously', () => {
    fc.assert(
      fc.property(
        emptyString(),
        emptyString(),
        emptyEventSelection(),
        (name, paramKey, event) => {
          const component = createComponent();
          const tag = createEmptyTag();
          component.ga4Tags = [tag];

          component.parameterModalMode = 'add';
          component.editingParamTagIndex = 0;
          component.editingParamIndex = -1;
          component.parameterFormData = { name, parameter: paramKey, event, isActive: true };
          component.parameterFormErrors = { name: '', parameter: '', event: '' };
          component.isParameterModalVisible = true;

          component.saveParameter();

          // All three fields should show errors
          expect(component.parameterFormErrors.name.length).toBeGreaterThan(0);
          expect(component.parameterFormErrors.parameter.length).toBeGreaterThan(0);
          expect(component.parameterFormErrors.event.length).toBeGreaterThan(0);

          // Array should remain unchanged
          expect(tag.parameters.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });
});
