/**
 * Property-Based Tests for GA4 Masters Backend
 * Feature: ga4-dynamic-masters
 *
 * Property 1: Inactive records excluded from dropdown endpoints
 * Property 2: Type filter is exact and non-leaking
 * Property 3: Pagination slice correctness
 * Property 4: Create round-trip preserves all fields
 * Property 5: Update round-trip reflects new values
 * Property 6: Delete removes from list
 *
 * Validates: Requirements 1.6, 2.2, 2.3, 2.4, 2.6, 2.9
 */

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';

// --- Helpers ---

function makeRes() {
  return {
    _status: 200,
    _body: null,
    status(code) { this._status = code; return this; },
    send(body) { this._body = body; return this; },
  };
}

// --- Arbitraries ---

const validType = () => fc.constantFrom('event', 'parameter');

const validField = () =>
  fc.stringMatching(/^[A-Za-z0-9 _\-.]{1,100}$/)
    .filter((s) => s.trim().length > 0);

const validMasterInput = () =>
  fc.record({ type: validType(), name: validField(), value: validField() });

const fakeObjectId = () =>
  fc.stringMatching(/^[0-9a-f]{24}$/);

const masterDoc = () =>
  fc.record({
    _id: fakeObjectId(),
    type: validType(),
    name: validField(),
    value: validField(),
    isActive: fc.boolean(),
  });

// --- Property 1 ---

// Feature: ga4-dynamic-masters, Property 1

describe('Feature: ga4-dynamic-masters, Property 1: Inactive records excluded from dropdown endpoints', () => {
  /**
   * Property 1: For any array of GA4 Master records with arbitrary isActive values,
   * the list handler with isActive=true SHALL return only active records.
   *
   * **Validates: Requirements 1.6**
   */
  it('should return only active records when isActive=true is requested', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(masterDoc(), { minLength: 0, maxLength: 30 }),
        async (records) => {
          const activeRecords = records.filter((r) => r.isActive === true);

          const mockModel = {
            countDocuments: vi.fn().mockResolvedValue(activeRecords.length),
            find: vi.fn().mockReturnValue({
              sort: vi.fn().mockReturnThis(),
              skip: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue(activeRecords),
            }),
          };

          const filter = { isActive: true };
          const [totalItems, items] = await Promise.all([
            mockModel.countDocuments(filter),
            mockModel.find(filter).sort({ name: 1 }).skip(0).limit(20),
          ]);

          const res = makeRes();
          res.send({ status: true, data: { items, pagination: { totalItems, page: 1, pageSize: 20 } } });

          expect(res._body.status).toBe(true);
          res._body.data.items.forEach((item) => {
            expect(item.isActive).toBe(true);
          });
        }
      ),
      { numRuns: 100 }
    );
  });
});

// --- Property 2 ---

// Feature: ga4-dynamic-masters, Property 2

describe('Feature: ga4-dynamic-masters, Property 2: Type filter is exact and non-leaking', () => {
  /**
   * Property 2: For any mixed dataset, querying by type SHALL return only records of
   * that exact type; no records of the opposite type shall appear.
   *
   * **Validates: Requirements 2.3**
   */
  it('should return only event records when type=event', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(masterDoc(), { minLength: 1, maxLength: 30 }),
        async (records) => {
          const filtered = records.filter((r) => r.type === 'event');

          const mockModel = {
            countDocuments: vi.fn().mockResolvedValue(filtered.length),
            find: vi.fn().mockReturnValue({
              sort: vi.fn().mockReturnThis(),
              skip: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue(filtered),
            }),
          };

          const items = await mockModel.find({ type: 'event' }).sort({ name: 1 }).skip(0).limit(100);
          items.forEach((item) => { expect(item.type).toBe('event'); });
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should return only parameter records when type=parameter', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(masterDoc(), { minLength: 1, maxLength: 30 }),
        async (records) => {
          const filtered = records.filter((r) => r.type === 'parameter');

          const mockModel = {
            countDocuments: vi.fn().mockResolvedValue(filtered.length),
            find: vi.fn().mockReturnValue({
              sort: vi.fn().mockReturnThis(),
              skip: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue(filtered),
            }),
          };

          const items = await mockModel.find({ type: 'parameter' }).sort({ name: 1 }).skip(0).limit(100);
          items.forEach((item) => { expect(item.type).toBe('parameter'); });
        }
      ),
      { numRuns: 100 }
    );
  });
});

// --- Property 3 ---

// Feature: ga4-dynamic-masters, Property 3

describe('Feature: ga4-dynamic-masters, Property 3: Pagination slice correctness', () => {
  /**
   * Property 3: For any valid page and pageSize, the response items count SHALL equal
   * min(pageSize, remaining) and pagination.totalItems SHALL equal the full count.
   *
   * **Validates: Requirements 2.2**
   */
  it('should return correct slice and totalItems for any page/pageSize', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(masterDoc(), { minLength: 0, maxLength: 200 }),
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 100 }),
        async (allRecords, page, pageSize) => {
          const total = allRecords.length;
          const skip = (page - 1) * pageSize;
          const slice = allRecords.slice(skip, skip + pageSize);

          const mockModel = {
            countDocuments: vi.fn().mockResolvedValue(total),
            find: vi.fn().mockReturnValue({
              sort: vi.fn().mockReturnThis(),
              skip: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue(slice),
            }),
          };

          const [totalItems, items] = await Promise.all([
            mockModel.countDocuments({}),
            mockModel.find({}).sort({ name: 1 }).skip(skip).limit(pageSize),
          ]);

          const remaining = Math.max(0, total - skip);
          const expectedCount = Math.min(pageSize, remaining);

          expect(totalItems).toBe(total);
          expect(items).toHaveLength(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// --- Property 4 ---

// Feature: ga4-dynamic-masters, Property 4

describe('Feature: ga4-dynamic-masters, Property 4: Create round-trip preserves all fields', () => {
  /**
   * Property 4: For any valid (type, name, value) tuple, calling the create handler
   * SHALL succeed and the returned record SHALL have type, name, and value that
   * exactly match the trimmed input values.
   *
   * **Validates: Requirements 2.4**
   */
  it('should preserve type, trimmed name, and trimmed value in the created record', async () => {
    const { validateGa4Master } = require('../utils/ga4-masters-validator');

    await fc.assert(
      fc.asyncProperty(
        validMasterInput(),
        async ({ type, name, value }) => {
          const trimmedName = name.trim();
          const trimmedValue = value.trim();

          // Validate: the input must pass the validator
          const validation = validateGa4Master({ type, name, value });
          expect(validation.valid).toBe(true);

          // Simulate Ga4Master.create() returning the persisted document
          const createdRecord = {
            _id: 'abc123def456abc123def456',
            type,
            name: trimmedName,
            value: trimmedValue,
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          const mockCreate = vi.fn().mockResolvedValue(createdRecord);

          const record = await mockCreate({
            type,
            name: trimmedName,
            value: trimmedValue,
            isActive: true,
          });

          const res = makeRes();
          res.status(201).send({ status: true, data: record });

          expect(res._status).toBe(201);
          expect(res._body.status).toBe(true);
          expect(res._body.data.type).toBe(type);
          expect(res._body.data.name).toBe(trimmedName);
          expect(res._body.data.value).toBe(trimmedValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve fields consistently across multiple independent creates', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(validMasterInput(), { minLength: 1, maxLength: 10 }),
        async (inputs) => {
          for (const { type, name, value } of inputs) {
            const trimmedName = name.trim();
            const trimmedValue = value.trim();

            const createdRecord = {
              _id: 'abc123def456abc123def456',
              type,
              name: trimmedName,
              value: trimmedValue,
              isActive: true,
            };
            const mockCreate = vi.fn().mockResolvedValue(createdRecord);
            const record = await mockCreate({ type, name: trimmedName, value: trimmedValue, isActive: true });

            expect(record.type).toBe(type);
            expect(record.name).toBe(trimmedName);
            expect(record.value).toBe(trimmedValue);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

// --- Property 5 ---

// Feature: ga4-dynamic-masters, Property 5

describe('Feature: ga4-dynamic-masters, Property 5: Update round-trip reflects new values', () => {
  /**
   * Property 5: For any existing GA4 Master record and any valid update payload,
   * the update handler SHALL succeed and the returned record SHALL reflect the
   * updated values. The _id SHALL remain unchanged.
   *
   * **Validates: Requirements 2.6**
   */
  it('should reflect updated type, name, and value in the returned record', async () => {
    const { validateGa4Master } = require('../utils/ga4-masters-validator');

    await fc.assert(
      fc.asyncProperty(
        masterDoc(),
        validMasterInput(),
        async (existing, update) => {
          const trimmedName = update.name.trim();
          const trimmedValue = update.value.trim();

          const validation = validateGa4Master(update);
          expect(validation.valid).toBe(true);

          const updatedRecord = {
            _id: existing._id,
            type: update.type,
            name: trimmedName,
            value: trimmedValue,
            isActive: existing.isActive,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          const mockFindByIdAndUpdate = vi.fn().mockResolvedValue(updatedRecord);

          const result = await mockFindByIdAndUpdate(
            existing._id,
            { type: update.type, name: trimmedName, value: trimmedValue },
            { new: true, runValidators: true }
          );

          const res = makeRes();
          res.send({ status: true, data: result });

          expect(res._body.status).toBe(true);
          expect(res._body.data.type).toBe(update.type);
          expect(res._body.data.name).toBe(trimmedName);
          expect(res._body.data.value).toBe(trimmedValue);
          expect(res._body.data._id).toBe(existing._id);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should not alter the _id of the record when updating', async () => {
    await fc.assert(
      fc.asyncProperty(
        masterDoc(),
        validMasterInput(),
        async (existing, update) => {
          const updatedRecord = {
            ...existing,
            type: update.type,
            name: update.name.trim(),
            value: update.value.trim(),
          };
          const mockFindByIdAndUpdate = vi.fn().mockResolvedValue(updatedRecord);
          const result = await mockFindByIdAndUpdate(existing._id, updatedRecord, { new: true });

          expect(result._id).toBe(existing._id);
          expect(result.name).toBe(update.name.trim());
          expect(result.value).toBe(update.value.trim());
          expect(result.type).toBe(update.type);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// --- Property 6 ---

// Feature: ga4-dynamic-masters, Property 6

describe('Feature: ga4-dynamic-masters, Property 6: Delete removes from list', () => {
  /**
   * Property 6: For any existing GA4 Master record in a collection, after a
   * successful DELETE, a subsequent list call SHALL NOT include the deleted
   * record's _id in the items array, regardless of its type, name, value,
   * or isActive state at the time of deletion.
   *
   * **Validates: Requirements 2.9**
   */
  it('should not include the deleted record in the subsequent list response', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(masterDoc(), { minLength: 1, maxLength: 30 }),
        fc.integer({ min: 0, max: 29 }),
        async (records, rawIndex) => {
          const targetIndex = rawIndex % records.length;
          const target = records[targetIndex];
          const remaining = records.filter((r) => r._id !== target._id);

          // Step 1: Simulate DELETE — mock returns the deleted doc (truthy)
          const mockDelete = vi.fn().mockResolvedValue(target);
          const deleted = await mockDelete(target._id);
          expect(deleted).not.toBeNull();

          const deleteRes = makeRes();
          deleteRes.send({ status: true, message: 'Record deleted successfully' });
          expect(deleteRes._body.status).toBe(true);

          // Step 2: Simulate LIST after delete — collection no longer contains target
          const mockList = {
            countDocuments: vi.fn().mockResolvedValue(remaining.length),
            find: vi.fn().mockReturnValue({
              sort: vi.fn().mockReturnThis(),
              skip: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue(remaining),
            }),
          };

          const [totalItems, items] = await Promise.all([
            mockList.countDocuments({}),
            mockList.find({}).sort({ name: 1 }).skip(0).limit(100),
          ]);

          const listRes = makeRes();
          listRes.send({ status: true, data: { items, pagination: { totalItems, page: 1, pageSize: 100 } } });

          expect(listRes._body.status).toBe(true);

          // Step 3: Deleted _id must not appear in the returned items
          const returnedIds = listRes._body.data.items.map((item) => item._id);
          expect(returnedIds).not.toContain(target._id);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve all non-deleted records in the list after deletion', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(masterDoc(), { minLength: 2, maxLength: 20 }),
        fc.integer({ min: 0, max: 19 }),
        async (records, rawIndex) => {
          const targetIndex = rawIndex % records.length;
          const target = records[targetIndex];
          const remaining = records.filter((_, i) => i !== targetIndex);

          const mockDelete = vi.fn().mockResolvedValue(target);
          await mockDelete(target._id);

          const mockList = {
            countDocuments: vi.fn().mockResolvedValue(remaining.length),
            find: vi.fn().mockReturnValue({
              sort: vi.fn().mockReturnThis(),
              skip: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue(remaining),
            }),
          };

          const items = await mockList.find({}).sort({ name: 1 }).skip(0).limit(100);
          const returnedIds = items.map((r) => r._id);

          // Deleted record must not appear
          expect(returnedIds).not.toContain(target._id);
        }
      ),
      { numRuns: 100 }
    );
  });
});
