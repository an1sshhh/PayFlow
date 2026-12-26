/**
 * Activity Audit — createDocument (KYC Configuration)
 *
 * The KYC Configuration page saves through POST /api/base/createDocument/document.
 * Previously this endpoint relied on the generic activityAudit middleware, which
 * logged new_data only — leaving old_data empty so the Activity Logs UI rendered
 * "Previous Value" as null. The endpoint now self-logs via auditWrite.logChange,
 * which produces a real before→after diff.
 *
 * These tests pin:
 *  1. The middleware no longer double-logs /api/base/createDocument/…
 *     (isAlreadyLogged returns true)
 *  2. auditWrite.computeDiff produces non-null old_data/new_data with the actual
 *     previous values for a KYC-style document update.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';

// ── Controller wiring tests ──────────────────────────────────────────────────
// The createDocument controller does `require("../models/" + req.params.model)`
// dynamically, which vi.mock cannot intercept. Instead we use the REAL document
// model and stub its Mongoose statics + Document.save (no DB connection needed),
// then assert logChange (via AdminLogs.addLogs) receives the correct action +
// before→after data.
//
// base.controller also imports modules with DB side-effects at load time
// (merchantBinConfig syncIndexes, funnel scheduler refresh) — mock those so
// importing the controller is side-effect free in tests.
vi.mock('../models/merchant_bin_config', () => {
  function MockMerchantBinConfig() {}
  MockMerchantBinConfig.syncIndexes = vi.fn().mockResolvedValue({});
  MockMerchantBinConfig.findOneAndUpdate = vi.fn().mockResolvedValue({});
  MockMerchantBinConfig.findOneAndDelete = vi.fn().mockResolvedValue(null);
  MockMerchantBinConfig.deleteOne = vi.fn().mockResolvedValue({});
  return MockMerchantBinConfig;
});

vi.mock('../controllers/funnel_report_scheduler.controller', () => ({
  refreshFunnelSchedules: vi.fn().mockResolvedValue({}),
}));

// payout_reports registers a `process.on("message")` handler at load that calls
// a bare (undefined) `generateOrderReports` — in the vitest worker any IPC
// message from the runner trips it and floods the worker with ReferenceErrors.
// Mock it so importing base.controller is side-effect free.
vi.mock('../services/payout_reports', () => ({
  generateOrderReports: vi.fn().mockResolvedValue(null),
}));

// Helper: a value that behaves like a Mongoose query result (has .lean()).
// NOTE: createDocument does `await model.findById(...).lean()` — the mock must
// return the query-like object SYNCHRONOUSLY (not a promise), otherwise `.lean()`
// is called on the promise and throws.
function asQueryResult(value) {
  return { lean: () => value };
}

describe('activityAudit — createDocument exclusion', () => {
  let isAlreadyLogged;

  beforeEach(async () => {
    const mod = await import('../middleware/activityAudit.js');
    isAlreadyLogged = mod.isAlreadyLogged;
  });

  it('marks /api/base/createDocument/ as already self-logged (no middleware double-log)', () => {
    expect(isAlreadyLogged('/api/base/createDocument/document')).toBe(true);
  });

  it('still classifies unrelated base routes as loggable', () => {
    expect(isAlreadyLogged('/api/base/payout')).toBe(false);
  });
});

describe('auditWrite.computeDiff — KYC document update', () => {
  let computeDiff;

  beforeEach(async () => {
    const mod = await import('../utils/auditWrite.js');
    computeDiff = mod.computeDiff;
  });

  const before = {
    _id: '64f0a1b2c3d4e5f6a7b8c9d0',
    business_type: 'bt-1',
    document_data: [
      { documenttype: 'personal_identity', documentname: 'Passport', mandatory: true },
    ],
  };

  const after = {
    _id: '64f0a1b2c3d4e5f6a7b8c9d0',
    business_type: 'bt-1',
    document_data: [
      { documenttype: 'personal_identity', documentname: 'Passport', mandatory: false },
    ],
  };

  it('captures the previous document_data in oldData (not null)', () => {
    const { changed, oldData, newData } = computeDiff(before, after);

    expect(changed).toContain('document_data');
    expect(oldData.document_data).toEqual(before.document_data);
    expect(newData.document_data).toEqual(after.document_data);
  });

  it('ignores timestamps and __v so they never pollute the diff', () => {
    const { changed } = computeDiff(
      { ...before, createdAt: '2024-01-01', updatedAt: '2024-01-01', __v: 0 },
      { ...after, createdAt: '2024-01-01', updatedAt: '2024-01-02', __v: 1 }
    );

    expect(changed).not.toContain('createdAt');
    expect(changed).not.toContain('updatedAt');
    expect(changed).not.toContain('__v');
    expect(changed).toContain('document_data');
  });
});

describe('baseController.createDocument — self-logging wiring', () => {
  let AdminLogs;
  let baseController;
  let DocumentModel;
  let saveSpy;

  beforeEach(async () => {
    // Reset so adminLogs/base.controller are fresh for each test.
    vi.resetModules();
    AdminLogs = require('../models/adminLogs');
    DocumentModel = require('../models/document');
    vi.spyOn(AdminLogs, 'addLogs').mockResolvedValue({});
    baseController = require('../controllers/base.controller');

    // Stub the Mongoose statics + save so no DB calls are made. The find* stubs
    // return query-like objects (with .lean()) SYNCHRONOUSLY, matching how
    // createDocument awaits `model.findById(...).lean()`.
    vi.spyOn(DocumentModel, 'findById').mockImplementation(() => asQueryResult(null));
    vi.spyOn(DocumentModel, 'findOne').mockImplementation(() => asQueryResult(null));
    vi.spyOn(DocumentModel, 'findByIdAndUpdate').mockImplementation(async (id, data) => ({ _id: id, ...data }));
    saveSpy = vi.spyOn(mongoose.Model.prototype, 'save').mockImplementation(function () {
      return Promise.resolve(this);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // payout_reports (loaded by base.controller) registers a process.on("message")
    // handler whose body calls a bare (undefined) `generateOrderReports`. In the
    // vitest worker, runner IPC messages hit it and throw ReferenceErrors at
    // teardown. Remove only those broken listeners — never vitest's own IPC.
    for (const listener of process.listeners('message')) {
      if (Function.prototype.toString.call(listener).includes('generateOrderReports')) {
        process.removeListener('message', listener);
      }
    }
  });

  function createReq(body) {
    return {
      body,
      params: { model: 'document' },
      headers: {},
      user: { id: 'user-1', first_name: 'Test', role: 'admin' },
    };
  }

  function createRes() {
    return { send: vi.fn() };
  }

  it('logs Update with the real previous document_data when editing by _id', async () => {
    const oldDoc = {
      _id: 'id-1',
      business_type: 'bt-1',
      document_data: [{ documenttype: 'personal_identity', documentname: 'Passport', mandatory: true }],
    };
    DocumentModel.findById.mockImplementation(() => asQueryResult(oldDoc));

    const req = createReq({
      _id: 'id-1',
      business_type: 'bt-1',
      document_data: [{ documenttype: 'personal_identity', documentname: 'Passport', mandatory: false }],
    });
    const res = createRes();
    await baseController.createDocument(req, res);

    expect(DocumentModel.findById).toHaveBeenCalledWith('id-1');
    expect(DocumentModel.findByIdAndUpdate).toHaveBeenCalledWith('id-1', req.body, { new: true });

    // logChange is fire-and-forget; wait for the (mocked) addLogs call.
    await vi.waitFor(() => expect(AdminLogs.addLogs).toHaveBeenCalledOnce());

    const args = AdminLogs.addLogs.mock.calls[0][0];
    expect(args.action).toBe('Update');
    // The addLogs spy captures the raw payload (stringification happens inside
    // the real addLogs); assert the previous values are present and non-null.
    expect(args.old_data.document_data).toEqual(oldDoc.document_data);
    expect(args.new_data.document_data[0].mandatory).toBe(false);
    expect(args.changed_fields).toContain('document_data');
  });

  it('logs Update when an existing business_type config is found', async () => {
    const existing = {
      _id: 'existing-id',
      business_type: 'bt-1',
      document_data: [{ documentname: 'Old Doc' }],
    };
    DocumentModel.findOne.mockImplementation(() => asQueryResult(existing));

    const req = createReq({ business_type: 'bt-1', document_data: [{ documentname: 'New Doc' }] });
    const res = createRes();
    await baseController.createDocument(req, res);

    await vi.waitFor(() => expect(AdminLogs.addLogs).toHaveBeenCalledOnce());
    const args = AdminLogs.addLogs.mock.calls[0][0];
    expect(args.action).toBe('Update');
    expect(args.old_data.document_data[0].documentname).toBe('Old Doc');
    expect(args.new_data.document_data[0].documentname).toBe('New Doc');
  });

  it('logs Create with empty before when creating a new config', async () => {
    DocumentModel.findOne.mockImplementation(() => asQueryResult(null));

    const req = createReq({ business_type: 'bt-2', document_data: [{ documentname: 'New' }] });
    const res = createRes();
    await baseController.createDocument(req, res);

    await vi.waitFor(() => expect(AdminLogs.addLogs).toHaveBeenCalledOnce());
    const args = AdminLogs.addLogs.mock.calls[0][0];
    expect(args.action).toBe('Create');
    expect(args.old_data.document_data).toBeUndefined();
    expect(args.new_data.document_data[0].documentname).toBe('New');
  });
});
