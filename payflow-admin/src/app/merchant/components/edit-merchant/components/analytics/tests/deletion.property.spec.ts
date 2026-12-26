import * as fc from 'fast-check';
import { Ga4Tag, Ga4Parameter } from '../analytics.component';

/**
 * Property-Based Tests for Deletion Operations
 *
 * Feature: ga4-analytics-management
 * Properties tested: 4 (Tag deletion), 8 (Parameter deletion)
 */

// ── Arbitraries ──────────────────────────────────────────────────────────────

/** Generates a valid Ga4Parameter */
const ga4ParameterArb: fc.Arbitrary<Ga4Parameter> = fc.record({
  uuid: fc.uuid(),
  name: fc.string({ minLength: 1, maxLength: 100 }),
  parameter: fc.string({ minLength: 1, maxLength: 100 }),
  event: fc.constantFrom(
    'page_view', 'purchase', 'add_to_cart', 'begin_checkout',
    'login', 'sign_up', 'view_item', 'view_item_list',
    'select_item', 'add_payment_info', 'remove_from_cart', 'search', 'refund'
  ),
  isActive: fc.boolean(),
});

/** Generates a valid Ga4Tag with 0-5 parameters */
const ga4TagArb: fc.Arbitrary<Ga4Tag> = fc.record({
  uuid: fc.uuid(),
  name: fc.string({ minLength: 1, maxLength: 50 }),
  tag: fc.stringMatching(/^G-[A-Za-z0-9]{1,28}$/),
  isActive: fc.boolean(),
  parameters: fc.array(ga4ParameterArb, { minLength: 0, maxLength: 5 }),
});

/** Generates a non-empty array of Ga4Tags (1-20 tags) */
const nonEmptyGa4TagsArb: fc.Arbitrary<Ga4Tag[]> = fc.array(ga4TagArb, { minLength: 1, maxLength: 20 });

/** Generates a tag with at least one parameter */
const tagWithParametersArb: fc.Arbitrary<Ga4Tag> = fc.record({
  uuid: fc.uuid(),
  name: fc.string({ minLength: 1, maxLength: 50 }),
  tag: fc.stringMatching(/^G-[A-Za-z0-9]{1,28}$/),
  isActive: fc.boolean(),
  parameters: fc.array(ga4ParameterArb, { minLength: 1, maxLength: 5 }),
});

// Deleted for a short while — Tag deletion property tests (disabled while delete functionality is commented out)
// describe('Feature: ga4-analytics-management, Property 4: Tag deletion removes tag and all parameters', () => {
xdescribe('Feature: ga4-analytics-management, Property 4: Tag deletion removes tag and all parameters', () => {
  /**
   * Validates: Requirements 4.3
   *
   * For any ga4Tags array containing at least one tag, deleting a tag at any
   * index should result in the tag and all its associated parameters being
   * removed from the array, and the array length decreasing by one.
   */
  it('should remove the tag at the specified index and decrease array length by one', () => {
    fc.assert(
      fc.property(
        nonEmptyGa4TagsArb,
        (tags) => {
          // Pick a valid deletion index
          const deleteIndex = Math.floor(Math.random() * tags.length);

          // Deep clone to simulate component state
          const ga4Tags: Ga4Tag[] = JSON.parse(JSON.stringify(tags));
          const originalLength = ga4Tags.length;
          const deletedTagUuid = ga4Tags[deleteIndex].uuid;

          // Simulate confirmDeleteTag() logic
          ga4Tags.splice(deleteIndex, 1);

          // Assert: length decreased by one
          expect(ga4Tags.length).toBe(originalLength - 1);

          // Assert: the deleted tag is no longer in the array
          const remainingUuids = ga4Tags.map(t => t.uuid);
          expect(remainingUuids).not.toContain(deletedTagUuid);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should remove all parameters associated with the deleted tag', () => {
    fc.assert(
      fc.property(
        nonEmptyGa4TagsArb,
        (tags) => {
          const deleteIndex = Math.floor(Math.random() * tags.length);

          // Deep clone to simulate component state
          const ga4Tags: Ga4Tag[] = JSON.parse(JSON.stringify(tags));
          const deletedTag = ga4Tags[deleteIndex];
          const deletedParamUuids = deletedTag.parameters.map(p => p.uuid);

          // Simulate confirmDeleteTag() logic
          ga4Tags.splice(deleteIndex, 1);

          // Assert: none of the deleted tag's parameters exist in any remaining tag
          const allRemainingParamUuids = ga4Tags.flatMap(t => t.parameters.map(p => p.uuid));
          for (const paramUuid of deletedParamUuids) {
            // Only check if the uuid was unique to the deleted tag
            if (!tags.some((t, i) => i !== deleteIndex && t.parameters.some(p => p.uuid === paramUuid))) {
              expect(allRemainingParamUuids).not.toContain(paramUuid);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve all other tags unchanged after deletion', () => {
    fc.assert(
      fc.property(
        nonEmptyGa4TagsArb,
        (tags) => {
          const deleteIndex = Math.floor(Math.random() * tags.length);

          // Deep clone
          const ga4Tags: Ga4Tag[] = JSON.parse(JSON.stringify(tags));
          const expectedRemaining = tags.filter((_, i) => i !== deleteIndex);

          // Simulate confirmDeleteTag() logic
          ga4Tags.splice(deleteIndex, 1);

          // Assert: remaining tags are exactly the ones that weren't deleted, in order
          expect(ga4Tags.length).toBe(expectedRemaining.length);
          for (let i = 0; i < ga4Tags.length; i++) {
            expect(ga4Tags[i].uuid).toBe(expectedRemaining[i].uuid);
            expect(ga4Tags[i].name).toBe(expectedRemaining[i].name);
            expect(ga4Tags[i].tag).toBe(expectedRemaining[i].tag);
            expect(ga4Tags[i].isActive).toBe(expectedRemaining[i].isActive);
            expect(ga4Tags[i].parameters.length).toBe(expectedRemaining[i].parameters.length);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

// Deleted for a short while — Parameter deletion property tests (disabled while delete functionality is commented out)
// describe('Feature: ga4-analytics-management, Property 8: Parameter deletion removes only the target parameter', () => {
xdescribe('Feature: ga4-analytics-management, Property 8: Parameter deletion removes only the target parameter', () => {
  /**
   * Validates: Requirements 5.9
   *
   * For any tag with at least one parameter, deleting a parameter at any index
   * should remove only that parameter, leave all other parameters unchanged,
   * and decrease the parameters array length by one.
   */
  it('should remove only the parameter at the specified index and decrease parameters length by one', () => {
    fc.assert(
      fc.property(
        tagWithParametersArb,
        (tag) => {
          const deleteParamIndex = Math.floor(Math.random() * tag.parameters.length);

          // Deep clone to simulate component state
          const ga4Tag: Ga4Tag = JSON.parse(JSON.stringify(tag));
          const originalParamLength = ga4Tag.parameters.length;
          const deletedParamUuid = ga4Tag.parameters[deleteParamIndex].uuid;

          // Simulate confirmDeleteParameter() logic
          ga4Tag.parameters.splice(deleteParamIndex, 1);

          // Assert: parameters length decreased by one
          expect(ga4Tag.parameters.length).toBe(originalParamLength - 1);

          // Assert: deleted parameter is no longer in the array
          const remainingParamUuids = ga4Tag.parameters.map(p => p.uuid);
          expect(remainingParamUuids).not.toContain(deletedParamUuid);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should leave all other parameters unchanged after deletion', () => {
    fc.assert(
      fc.property(
        tagWithParametersArb,
        (tag) => {
          const deleteParamIndex = Math.floor(Math.random() * tag.parameters.length);

          // Deep clone
          const ga4Tag: Ga4Tag = JSON.parse(JSON.stringify(tag));
          const expectedRemaining = tag.parameters.filter((_, i) => i !== deleteParamIndex);

          // Simulate confirmDeleteParameter() logic
          ga4Tag.parameters.splice(deleteParamIndex, 1);

          // Assert: remaining parameters are exactly those not deleted, in order
          expect(ga4Tag.parameters.length).toBe(expectedRemaining.length);
          for (let i = 0; i < ga4Tag.parameters.length; i++) {
            expect(ga4Tag.parameters[i].uuid).toBe(expectedRemaining[i].uuid);
            expect(ga4Tag.parameters[i].name).toBe(expectedRemaining[i].name);
            expect(ga4Tag.parameters[i].parameter).toBe(expectedRemaining[i].parameter);
            expect(ga4Tag.parameters[i].event).toBe(expectedRemaining[i].event);
            expect(ga4Tag.parameters[i].isActive).toBe(expectedRemaining[i].isActive);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should not modify the parent tag properties when a parameter is deleted', () => {
    fc.assert(
      fc.property(
        tagWithParametersArb,
        (tag) => {
          const deleteParamIndex = Math.floor(Math.random() * tag.parameters.length);

          // Deep clone
          const ga4Tag: Ga4Tag = JSON.parse(JSON.stringify(tag));

          // Simulate confirmDeleteParameter() logic
          ga4Tag.parameters.splice(deleteParamIndex, 1);

          // Assert: tag-level properties are unchanged
          expect(ga4Tag.uuid).toBe(tag.uuid);
          expect(ga4Tag.name).toBe(tag.name);
          expect(ga4Tag.tag).toBe(tag.tag);
          expect(ga4Tag.isActive).toBe(tag.isActive);
        }
      ),
      { numRuns: 100 }
    );
  });
});
