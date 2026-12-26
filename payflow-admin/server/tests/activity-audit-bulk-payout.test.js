/**
 * Activity Audit — Bulk Payout Upload
 *
 * Validates that a Bulk Payout file upload (POST /api/base/payout) is correctly
 * captured by the activityAudit middleware with:
 *
 * 1. Action "Create" (classify)
 * 2. Module label "Bulk Payout" (resolveLabel)
 * 3. Status "Success" on 200 response
 * 4. Correct User Name from req.user (first_name)
 * 5. No logging when req.user is absent (unauthenticated)
 * 6. No logging for already-instrumented routes (isAlreadyLogged)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Paths to test ─────────────────────────────────────────────────────────────

const BULK_PAYOUT_PATH = '/api/base/payout';
const BULK_PAYOUT_FILE_PATH = '/api/base/bulk-payout/file/some-id';
const ALREADY_LOGGED_PATHS = [
  '/api/base/create',
  '/api/base/delete',
  '/api/base/create/merchant',
  '/api/base/createDocument/document',
  '/api/base/update/merchant/abc123',
  '/api/scheduler/jobs',
  '/api/scheduler/jobs/some-job-id',
  '/api/scheduler/jobs/some-job-id/toggle',
  '/api/scheduler/trigger/some-job-id',
  '/api/merchant-roles/something',
  '/api/merchant-routes/something',
  '/api/admin-menu/something',
  '/api/ga4-masters/something',
  '/api/card-schema-regex/something',
  '/api/bin-config/something',
  '/api/base/eod-report/export-log',
];

// The middleware does `const AdminLogs = require("../models/adminLogs")` at the
// top level.  `require()` returns the same cached exports object every time, so
// spying on that object's `addLogs` method BEFORE the middleware module is
// loaded guarantees the middleware sees the spy.
let AdminLogs;

beforeEach(async () => {
  // Clear any previous require cache so we get a fresh AdminLogs reference.
  // This MUST happen before the spy is set up.
  vi.resetModules();

  // Grab the real model — we'll spy on its addLogs method.
  AdminLogs = require('../models/adminLogs');

  // Replace addLogs with a mock that returns a resolved promise (the real
  // method returns new AdminLogs({…}).save()).
  vi.spyOn(AdminLogs, 'addLogs').mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── classify() — Pure function tests ────────────────────────────────────────

describe('classify() — action classification', () => {
  beforeEach(async () => {
    const mod = await import('../middleware/activityAudit.js');
    // test-only exports are set in the activityAudit module after module.exports
    // is assigned (only when NODE_ENV === 'test').
    ({ classify: classify, resolveLabel: resolveLabel, bodyHasRecordId: bodyHasRecordId, isAlreadyLogged: isAlreadyLogged } = mod);
  });

  let classify, resolveLabel, bodyHasRecordId, isAlreadyLogged;

  it('returns "Create" for POST /api/base/payout', () => {
    expect(classify('POST', BULK_PAYOUT_PATH)).toBe('Create');
  });

  it('returns null for bulk-payout file download (GET) — not matched by EXPORT_PATTERN', () => {
    // The EXPORT_PATTERN regex does not currently cover /api/base/bulk-payout/file/:id
    // because the path contains `/file/` not `sample-?file` or `/export` or `/download`.
    expect(classify('GET', BULK_PAYOUT_FILE_PATH)).toBeNull();
  });

  it('returns null for GET (no mutation)', () => {
    expect(classify('GET', BULK_PAYOUT_PATH)).toBeNull();
  });

  it('returns null for POST read patterns', () => {
    expect(classify('POST', '/api/base/filter')).toBeNull();
    expect(classify('POST', '/api/base/list')).toBeNull();
    expect(classify('POST', '/api/base/find/data/byid')).toBeNull();
  });

  // Recon Transaction Compare: the CSV export (GET /export) and the client-side
  // PDF audit beacon (POST /export-log) must both be logged as "Export", while
  // the data-list POST stays unlogged (READ_PATTERN) so the PDF export is
  // recorded exactly once.
  it('returns "Export" for recon-txn-compare CSV export and PDF beacon', () => {
    expect(classify('GET', '/api/base/recon-txn-compare/export')).toBe('Export');
    expect(classify('POST', '/api/base/recon-txn-compare/export-log')).toBe('Export');
  });

  it('returns null for recon-txn-compare list (read — no duplicate log)', () => {
    expect(classify('POST', '/api/base/recon-txn-compare/list')).toBeNull();
  });

  it('returns "Delete" for DELETE method', () => {
    expect(classify('DELETE', '/api/base/payout')).toBe('Delete');
  });

  it('returns "Update" for PUT method', () => {
    expect(classify('PUT', '/api/base/payout')).toBe('Update');
  });
});

// ─── resolveLabel() — Pure function tests ────────────────────────────────────

describe('resolveLabel() — module label resolution', () => {
  let resolveLabel;

  beforeEach(async () => {
    const mod = await import('../middleware/activityAudit.js');
    resolveLabel = mod.resolveLabel;
  });

  it('returns "Bulk Payout" for /api/base/payout', () => {
    expect(resolveLabel(BULK_PAYOUT_PATH)).toBe('Bulk Payout');
  });

  it('returns "Bulk Payout" for /api/base/payout with trailing slash', () => {
    expect(resolveLabel('/api/base/payout/')).toBe('Bulk Payout');
  });

  it('returns "Bulk Payout" for /api/base/payout/file/some-id', () => {
    expect(resolveLabel(BULK_PAYOUT_FILE_PATH)).toBe('Bulk Payout');
  });

  it('returns "Load Money" for /api/base/payouts_ledger', () => {
    expect(resolveLabel('/api/base/payouts_ledger')).toBe('Load Money');
  });

  it('returns "Reconciliation" for /api/base/recon', () => {
    expect(resolveLabel('/api/base/recon')).toBe('Reconciliation');
  });

  it('returns "Recon Transaction Compare" for recon-txn-compare export paths', () => {
    expect(resolveLabel('/api/base/recon-txn-compare/export')).toBe('Recon Transaction Compare');
    expect(resolveLabel('/api/base/recon-txn-compare/export-log')).toBe('Recon Transaction Compare');
  });

  it('falls back to PREFIX_LABELS for known prefixes', () => {
    expect(resolveLabel('/api/merchant/something')).toBe('Merchant Management');
    expect(resolveLabel('/api/acquirer/config')).toBe('Acquirer Configuration');
  });

  it('falls back to titleized segment for unknown prefixes', () => {
    expect(resolveLabel('/api/custom-page/do-something')).toBe('Do Something');
  });
});

// ─── isAlreadyLogged() — Pure function tests ─────────────────────────────────

describe('isAlreadyLogged() — duplicate-log prevention', () => {
  let isAlreadyLogged;

  beforeEach(async () => {
    const mod = await import('../middleware/activityAudit.js');
    isAlreadyLogged = mod.isAlreadyLogged;
  });

  it.each(ALREADY_LOGGED_PATHS)('returns true for %s', (path) => {
    expect(isAlreadyLogged(path)).toBe(true);
  });

  it('returns false for /api/base/payout', () => {
    expect(isAlreadyLogged(BULK_PAYOUT_PATH)).toBe(false);
  });

  it('returns false for /api/base/payout/file/some-id', () => {
    expect(isAlreadyLogged(BULK_PAYOUT_FILE_PATH)).toBe(false);
  });
});

// ─── bodyHasRecordId() — Pure function tests ────────────────────────────────

describe('bodyHasRecordId() — edit vs create detection', () => {
  let bodyHasRecordId;

  beforeEach(async () => {
    const mod = await import('../middleware/activityAudit.js');
    bodyHasRecordId = mod.bodyHasRecordId;
  });

  it('returns true when body has _id', () => {
    const req = { body: { _id: 'abc123', name: 'test' } };
    expect(bodyHasRecordId(req)).toBe(true);
  });

  it('returns true when body has id', () => {
    const req = { body: { id: 'abc123' } };
    expect(bodyHasRecordId(req)).toBe(true);
  });

  it('returns true when data has _id', () => {
    const req = { body: { data: { _id: 'abc123' } } };
    expect(bodyHasRecordId(req)).toBe(true);
  });

  it('returns false for empty body', () => {
    const req = { body: {} };
    expect(bodyHasRecordId(req)).toBe(false);
  });

  it('returns false for a FormData upload body (file + merchant only)', () => {
    const req = { body: { merchant: 'm123' } };
    expect(bodyHasRecordId(req)).toBe(false);
  });

  it('returns false when body is null', () => {
    const req = { body: null };
    expect(bodyHasRecordId(req)).toBe(false);
  });
});

// ─── Middleware integration tests ────────────────────────────────────────────

describe('activityAudit middleware — Bulk Payout upload', () => {
  let activityAudit;

  beforeEach(async () => {
    const mod = await import('../middleware/activityAudit.js');
    activityAudit = mod.default;
  });

  function createMockReq({
    method = 'POST',
    path = BULK_PAYOUT_PATH,
    user = { id: 'user-123', first_name: 'Rahul', email: 'rahul@test.com', role: 'admin' },
    body = {},
    headers = {},
  } = {}) {
    return {
      method,
      originalUrl: path,
      url: path,
      user,
      body,
      headers: { ...headers },
    };
  }

  function createMockRes() {
    const events = {};
    return {
      statusCode: 200,
      on: vi.fn((event, handler) => {
        events[event] = handler;
      }),
      _emitFinish() {
        if (events.finish) events.finish();
      },
    };
  }

  it('logs a Bulk Payout upload with action "Create" and status "Success"', () => {
    const mockReq = createMockReq();
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).toHaveBeenCalledOnce();
    const callArgs = AdminLogs.addLogs.mock.calls[0][0];
    expect(callArgs.action).toBe('Create');
    expect(callArgs.module_name).toBe('Bulk Payout');
    expect(callArgs.module_label).toBe('Bulk Payout');
    expect(callArgs.status).toBe('Success');
    expect(callArgs.is_error).toBe(false);
    expect(callArgs.created_by).toBe('user-123');
    expect(callArgs.created_by_name).toBe('Rahul');
    expect(callArgs.platform).toBe('Admin Panel');
    expect(callArgs.type).toBe('auto');
  });

  it('logs status "Failure" when response status >= 400', () => {
    const mockReq = createMockReq();
    const mockRes = createMockRes();
    mockRes.statusCode = 500;
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).toHaveBeenCalledOnce();
    const callArgs = AdminLogs.addLogs.mock.calls[0][0];
    expect(callArgs.status).toBe('Failure');
    expect(callArgs.is_error).toBe(true);
  });

  it('uses the x-activity-page header when present', () => {
    const mockReq = createMockReq({
      headers: { 'x-activity-page': 'Payouts → Bulk Payout' },
    });
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).toHaveBeenCalledOnce();
    const callArgs = AdminLogs.addLogs.mock.calls[0][0];
    expect(callArgs.module_name).toBe('Payouts → Bulk Payout');
  });

  it('prefers user.first_name for created_by_name', () => {
    const mockReq = createMockReq({
      user: { id: 'user-456', first_name: 'Test', name: 'User', email: 'test@test.com' },
    });
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).toHaveBeenCalledOnce();
    const callArgs = AdminLogs.addLogs.mock.calls[0][0];
    expect(callArgs.created_by_name).toBe('Test');
  });

  it('falls back to user.email when first_name is absent', () => {
    const mockReq = createMockReq({
      user: { id: 'user-789', email: 'nofirstname@test.com' },
    });
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).toHaveBeenCalledOnce();
    const callArgs = AdminLogs.addLogs.mock.calls[0][0];
    expect(callArgs.created_by_name).toBe('nofirstname@test.com');
  });

  it('skips logging when req.user is absent (unauthenticated)', () => {
    const mockReq = createMockReq({ user: null });
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).not.toHaveBeenCalled();
  });

  it('skips logging when req.user.id is absent', () => {
    const mockReq = createMockReq({ user: { email: 'no-id@test.com' } });
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).not.toHaveBeenCalled();
  });

  it('reclassifies Create as Update when body has record id', () => {
    const mockReq = createMockReq({
      body: { _id: 'existing-id', merchant: 'm123' },
    });
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).toHaveBeenCalledOnce();
    const callArgs = AdminLogs.addLogs.mock.calls[0][0];
    expect(callArgs.action).toBe('Update');
  });

  it('skips logging for already-instrumented routes', () => {
    const mockReq = createMockReq({ path: '/api/base/create' });
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).not.toHaveBeenCalled();
  });

  it('calls next() synchronously (never blocks request flow)', () => {
    const mockReq = createMockReq();
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);

    expect(mockNext).toHaveBeenCalledOnce();
  });

  it('emits the correct action_description with cleaned path', () => {
    const mockReq = createMockReq();
    const mockRes = createMockRes();
    const mockNext = vi.fn();

    activityAudit(mockReq, mockRes, mockNext);
    mockRes._emitFinish();

    expect(AdminLogs.addLogs).toHaveBeenCalledOnce();
    const callArgs = AdminLogs.addLogs.mock.calls[0][0];
    expect(callArgs.action_description).toBe('Create — POST /api/base/payout');
  });
});
