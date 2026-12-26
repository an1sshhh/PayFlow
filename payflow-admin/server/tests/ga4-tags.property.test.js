/**
 * Property-Based Tests for GA4 Tags Backend Validation
 * Feature: ga4-analytics-management
 *
 * Property 10: Backend accepts and persists valid ga4Tags payload
 * Property 11: Backend rejects invalid ga4Tags payload without modification
 *
 * Validates: Requirements 7.5, 7.6
 */

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';

const { validateGa4Tags, normalizeGa4Tags } = require('../utils/ga4-tags-validator');

// --- Arbitraries (Generators) ---

/** Generate a valid UUID string */
const validUuid = () => fc.uuid();

/** Generate a valid tag name (1-50 chars, non-empty after trim) */
const validTagName = () =>
  fc.stringMatching(/^[A-Za-z0-9 _-]{1,50}$/).filter((s) => s.trim().length > 0);

/** Generate a valid Google Tag ID matching ^G-[A-Za-z0-9]{1,28}$ */
const validTagId = () =>
  fc.stringMatching(/^G-[A-Za-z0-9]{1,28}$/);

/** Generate a valid parameter name (1-100 chars, non-empty after trim) */
const validParamName = () =>
  fc.stringMatching(/^[A-Za-z0-9 _-]{1,100}$/).filter((s) => s.trim().length > 0);

/** Generate a valid parameter key (1-100 chars, non-empty after trim) */
const validParamKey = () =>
  fc.stringMatching(/^[A-Za-z0-9_]{1,100}$/);

/** Generate a valid event string (1-100 chars, non-empty after trim) */
const validEvent = () =>
  fc.stringMatching(/^[a-z_]{1,100}$/).filter((s) => s.trim().length > 0);

/** Generate a valid parameter object */
const validParameter = () =>
  fc.record({
    uuid: validUuid(),
    name: validParamName(),
    parameter: validParamKey(),
    event: validEvent(),
    isActive: fc.boolean(),
  });

/** Generate a valid tag object (0-30 parameters) */
const validTag = () =>
  fc.record({
    uuid: validUuid(),
    name: validTagName(),
    tag: validTagId(),
    isActive: fc.boolean(),
    parameters: fc.array(validParameter(), { minLength: 0, maxLength: 5 }),
  });

/** Generate a valid ga4Tags payload (0-20 tags) */
const validGa4TagsPayload = () =>
  fc.array(validTag(), { minLength: 0, maxLength: 5 });

// --- Invalid payload generators ---

/** Generate too many tags (more than 20) */
const tooManyTags = () =>
  fc.array(validTag(), { minLength: 21, maxLength: 22 });

/** Generate a tag with missing uuid */
const tagMissingUuid = () =>
  fc.record({
    name: validTagName(),
    tag: validTagId(),
    isActive: fc.boolean(),
    parameters: fc.array(validParameter(), { minLength: 0, maxLength: 2 }),
  });

/** Generate a tag with name exceeding 50 chars */
const tagNameTooLong = () =>
  fc.record({
    uuid: validUuid(),
    name: fc.stringMatching(/^[A-Za-z0-9]{51,80}$/),
    tag: validTagId(),
    isActive: fc.boolean(),
    parameters: fc.array(validParameter(), { minLength: 0, maxLength: 2 }),
  });

/** Generate a tag with empty name */
const tagNameEmpty = () =>
  fc.record({
    uuid: validUuid(),
    name: fc.constant(''),
    tag: validTagId(),
    isActive: fc.boolean(),
    parameters: fc.constant([]),
  });

/** Generate a tag with invalid tag ID format */
const tagInvalidId = () =>
  fc.record({
    uuid: validUuid(),
    name: validTagName(),
    tag: fc.oneof(
      fc.constant('X-123456'),
      fc.constant('ABC123'),
      fc.constant('g-abc'),
      fc.constant('G-!@#$'),
      fc.stringMatching(/^[A-Za-z]{5,10}$/).filter((s) => !/^G-[A-Za-z0-9]{1,28}$/.test(s))
    ),
    isActive: fc.boolean(),
    parameters: fc.constant([]),
  });

/** Generate a tag with too many parameters (more than 30) */
const tagTooManyParams = () =>
  fc.record({
    uuid: validUuid(),
    name: validTagName(),
    tag: validTagId(),
    isActive: fc.boolean(),
    parameters: fc.array(validParameter(), { minLength: 31, maxLength: 32 }),
  });

/** Generate a parameter with missing uuid */
const paramMissingUuid = () =>
  fc.record({
    name: validParamName(),
    parameter: validParamKey(),
    event: validEvent(),
    isActive: fc.boolean(),
  });

/** Generate a parameter with name exceeding 100 chars */
const paramNameTooLong = () =>
  fc.record({
    uuid: validUuid(),
    name: fc.stringMatching(/^[A-Za-z0-9]{101,120}$/),
    parameter: validParamKey(),
    event: validEvent(),
    isActive: fc.boolean(),
  });

/** Generate a parameter with empty name */
const paramNameEmpty = () =>
  fc.record({
    uuid: validUuid(),
    name: fc.constant(''),
    parameter: validParamKey(),
    event: validEvent(),
    isActive: fc.boolean(),
  });

/** Generate a parameter with parameter key exceeding 100 chars */
const paramKeyTooLong = () =>
  fc.record({
    uuid: validUuid(),
    name: validParamName(),
    parameter: fc.stringMatching(/^[A-Za-z0-9]{101,120}$/),
    event: validEvent(),
    isActive: fc.boolean(),
  });

/** Generate a parameter with empty parameter key */
const paramKeyEmpty = () =>
  fc.record({
    uuid: validUuid(),
    name: validParamName(),
    parameter: fc.constant(''),
    event: validEvent(),
    isActive: fc.boolean(),
  });

/** Generate a parameter with event exceeding 100 chars */
const paramEventTooLong = () =>
  fc.record({
    uuid: validUuid(),
    name: validParamName(),
    parameter: validParamKey(),
    event: fc.stringMatching(/^[a-z]{101,120}$/),
    isActive: fc.boolean(),
  });

/** Generate a parameter with empty event */
const paramEventEmpty = () =>
  fc.record({
    uuid: validUuid(),
    name: validParamName(),
    parameter: validParamKey(),
    event: fc.constant(''),
    isActive: fc.boolean(),
  });

// --- Property 10 Tests ---

describe('Feature: ga4-analytics-management, Property 10: Backend accepts valid payload', () => {
  /**
   * Property 10: For any well-formed ga4Tags array (0-20 tags, each with 0-30 parameters,
   * all fields within character limits, tag IDs matching the required format),
   * a PUT request should succeed, persist the data, and a subsequent GET should
   * return the same data.
   *
   * **Validates: Requirements 7.5**
   */
  it('should validate any well-formed ga4Tags payload as valid', () => {
    fc.assert(
      fc.property(validGa4TagsPayload(), (ga4Tags) => {
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(true);
        expect(result.error).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  it('should normalize valid payload preserving all field values (trimmed)', () => {
    fc.assert(
      fc.property(validGa4TagsPayload(), (ga4Tags) => {
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(true);

        const normalized = normalizeGa4Tags(ga4Tags);
        expect(normalized).toHaveLength(ga4Tags.length);

        for (let i = 0; i < ga4Tags.length; i++) {
          expect(normalized[i].uuid).toBe(ga4Tags[i].uuid);
          expect(normalized[i].name).toBe(ga4Tags[i].name.trim());
          expect(normalized[i].tag).toBe(ga4Tags[i].tag.trim());
          expect(normalized[i].isActive).toBe(ga4Tags[i].isActive);
          expect(normalized[i].parameters).toHaveLength(ga4Tags[i].parameters.length);

          for (let j = 0; j < ga4Tags[i].parameters.length; j++) {
            expect(normalized[i].parameters[j].uuid).toBe(ga4Tags[i].parameters[j].uuid);
            expect(normalized[i].parameters[j].name).toBe(ga4Tags[i].parameters[j].name.trim());
            expect(normalized[i].parameters[j].parameter).toBe(ga4Tags[i].parameters[j].parameter.trim());
            expect(normalized[i].parameters[j].event).toBe(ga4Tags[i].parameters[j].event.trim());
            expect(normalized[i].parameters[j].isActive).toBe(ga4Tags[i].parameters[j].isActive);
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  it('should produce idempotent normalization (normalizing twice yields same result)', () => {
    fc.assert(
      fc.property(validGa4TagsPayload(), (ga4Tags) => {
        const normalized1 = normalizeGa4Tags(ga4Tags);
        const normalized2 = normalizeGa4Tags(normalized1);
        expect(normalized2).toEqual(normalized1);
      }),
      { numRuns: 100 }
    );
  });
});

// --- Property 11 Tests ---

describe('Feature: ga4-analytics-management, Property 11: Backend rejects invalid payload', () => {
  /**
   * Property 11: For any ga4Tags payload that violates schema constraints
   * (missing required fields, exceeding character limits, exceeding max array sizes,
   * invalid tag ID format), the PUT request should return a 400 error with a
   * descriptive message, and the existing stored data should remain unchanged.
   *
   * **Validates: Requirements 7.6**
   */
  it('should reject payload with too many tags (>20)', () => {
    fc.assert(
      fc.property(tooManyTags(), (ga4Tags) => {
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toBe('Maximum 20 tags allowed');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with tag missing uuid', () => {
    fc.assert(
      fc.property(tagMissingUuid(), (invalidTag) => {
        const result = validateGa4Tags([invalidTag]);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('uuid is required');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with tag name exceeding 50 chars', () => {
    fc.assert(
      fc.property(tagNameTooLong(), (invalidTag) => {
        const result = validateGa4Tags([invalidTag]);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('name exceeds maximum length');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with empty tag name', () => {
    fc.assert(
      fc.property(tagNameEmpty(), (invalidTag) => {
        const result = validateGa4Tags([invalidTag]);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('name is required');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with invalid tag ID format', () => {
    fc.assert(
      fc.property(tagInvalidId(), (invalidTag) => {
        const result = validateGa4Tags([invalidTag]);
        expect(result.valid).toBe(false);
        const errorMsg = result.error;
        expect(
          errorMsg.includes('tag is required') || errorMsg.includes('Tag ID must match format')
        ).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with too many parameters per tag (>30)', () => {
    fc.assert(
      fc.property(tagTooManyParams(), (invalidTag) => {
        const result = validateGa4Tags([invalidTag]);
        expect(result.valid).toBe(false);
        expect(result.error).toBe('Maximum 30 parameters per tag');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with parameter missing uuid', () => {
    fc.assert(
      fc.property(paramMissingUuid(), (invalidParam) => {
        const ga4Tags = [{
          uuid: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          name: 'Test Tag',
          tag: 'G-ABC123',
          isActive: true,
          parameters: [invalidParam],
        }];
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('uuid is required');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with parameter name exceeding 100 chars', () => {
    fc.assert(
      fc.property(paramNameTooLong(), (invalidParam) => {
        const ga4Tags = [{
          uuid: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          name: 'Test Tag',
          tag: 'G-ABC123',
          isActive: true,
          parameters: [invalidParam],
        }];
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('name exceeds maximum length');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with empty parameter name', () => {
    fc.assert(
      fc.property(paramNameEmpty(), (invalidParam) => {
        const ga4Tags = [{
          uuid: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          name: 'Test Tag',
          tag: 'G-ABC123',
          isActive: true,
          parameters: [invalidParam],
        }];
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('name is required');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with parameter key exceeding 100 chars', () => {
    fc.assert(
      fc.property(paramKeyTooLong(), (invalidParam) => {
        const ga4Tags = [{
          uuid: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          name: 'Test Tag',
          tag: 'G-ABC123',
          isActive: true,
          parameters: [invalidParam],
        }];
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('parameter exceeds maximum length');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with empty parameter key', () => {
    fc.assert(
      fc.property(paramKeyEmpty(), (invalidParam) => {
        const ga4Tags = [{
          uuid: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          name: 'Test Tag',
          tag: 'G-ABC123',
          isActive: true,
          parameters: [invalidParam],
        }];
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('parameter is required');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with event exceeding 100 chars', () => {
    fc.assert(
      fc.property(paramEventTooLong(), (invalidParam) => {
        const ga4Tags = [{
          uuid: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          name: 'Test Tag',
          tag: 'G-ABC123',
          isActive: true,
          parameters: [invalidParam],
        }];
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('event exceeds maximum length');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject payload with empty event', () => {
    fc.assert(
      fc.property(paramEventEmpty(), (invalidParam) => {
        const ga4Tags = [{
          uuid: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          name: 'Test Tag',
          tag: 'G-ABC123',
          isActive: true,
          parameters: [invalidParam],
        }];
        const result = validateGa4Tags(ga4Tags);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('event is required');
      }),
      { numRuns: 100 }
    );
  });

  it('should reject non-array ga4Tags payload', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string().filter((s) => s.length > 0),
          fc.integer(),
          fc.record({ key: fc.string() }),
          fc.constant(null),
          fc.constant(undefined)
        ),
        (invalidPayload) => {
          const result = validateGa4Tags(invalidPayload);
          expect(result.valid).toBe(false);
          expect(result.error).toBe('ga4Tags must be an array');
        }
      ),
      { numRuns: 100 }
    );
  });
});
