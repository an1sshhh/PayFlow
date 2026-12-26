/**
 * Startup migrations (services/startupMigrations.js): run once per database,
 * skip when already claimed, retry after a failure.
 */
import { describe, it, expect, vi } from 'vitest';

const { runStartupMigrations, MIGRATIONS } = require('../services/startupMigrations');

function fakeCollection() {
  const docs = new Map();
  return {
    docs,
    insertOne: vi.fn(async (doc) => {
      if (docs.has(doc._id)) throw Object.assign(new Error('dup'), { code: 11000 });
      docs.set(doc._id, { ...doc });
    }),
    updateOne: vi.fn(async (f, u) => { Object.assign(docs.get(f._id), u.$set); }),
    deleteOne: vi.fn(async (f) => { docs.delete(f._id); }),
  };
}

describe('startup migrations', () => {
  it('runs each migration once per database', async () => {
    const collection = fakeCollection();
    const run = vi.fn(async () => 'ok');
    const migrations = [{ id: 'm1', run }];
    await runStartupMigrations({ migrations, collection });
    await runStartupMigrations({ migrations, collection }); // next restart
    expect(run).toHaveBeenCalledTimes(1);
    expect(collection.docs.get('m1')).toMatchObject({ status: 'done', summary: 'ok' });
  });

  it('two processes starting together: only one runs it', async () => {
    const collection = fakeCollection();
    const run = vi.fn(async () => 'ok');
    const migrations = [{ id: 'm1', run }];
    await Promise.all([runStartupMigrations({ migrations, collection }), runStartupMigrations({ migrations, collection })]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a failed migration is retried on the next start', async () => {
    const collection = fakeCollection();
    const run = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce('ok');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const migrations = [{ id: 'm1', run }];
    await runStartupMigrations({ migrations, collection });
    expect(collection.docs.has('m1')).toBe(false);
    await runStartupMigrations({ migrations, collection });
    expect(run).toHaveBeenCalledTimes(2);
    expect(collection.docs.get('m1').status).toBe('done');
  });

  it('adds "Delete" to both User Management pages', async () => {
    const PermissionMaster = require('../models/permission_master');
    const update = vi.spyOn(PermissionMaster, 'updateMany').mockResolvedValue({ matchedCount: 2, modifiedCount: 2 });
    const migration = MIGRATIONS.find((m) => m.id === '2026-11-02-user-management-delete-permission');
    const summary = await migration.run();
    expect(update).toHaveBeenCalledWith(
      { panel: 'admin', label: { $in: ['Merchant User Management', 'User Management'] } },
      { $addToSet: { access: 'Delete' } }
    );
    expect(summary).toMatch(/modified 2/);
  });
});

describe('User-Agent Logs page migration', () => {
  const { ensureTxnUserAgentLogsPage, MIGRATIONS: ALL } = require('../services/startupMigrations');
  const lean = (v) => ({ lean: async () => v, sort() { return this; }, select() { return this; } });

  it('is registered as a startup migration', () => {
    expect(ALL.some((m) => m.id === '2026-11-03-user-agent-logs-page')).toBe(true);
  });

  it('creates the page after the last Masters page when missing', async () => {
    const PM = {
      findOne: vi.fn().mockReturnValueOnce(lean(null)).mockReturnValueOnce(lean({ order: 76 })),
      create: vi.fn(async () => ({})),
      updateOne: vi.fn(),
    };
    const summary = await ensureTxnUserAgentLogsPage(PM);
    expect(PM.create).toHaveBeenCalledWith(expect.objectContaining({
      panel: 'admin', pageId: 'txn-user-agent-logs', parentId: 'grp-masters',
      label: 'User-Agent Logs', route: '/txn-user-agent-logs',
      access: ['View', 'Delete', 'Export'], order: 77, status: true,
    }));
    expect(PM.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatch(/created/);
  });

  it('only adds missing actions to an existing row (no duplicate, no removal)', async () => {
    const PM = {
      findOne: vi.fn().mockReturnValueOnce(lean({ _id: 'x', pageId: 'txn-user-agent-logs' })),
      create: vi.fn(),
      updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
    };
    await ensureTxnUserAgentLogsPage(PM);
    expect(PM.create).not.toHaveBeenCalled();
    expect(PM.updateOne).toHaveBeenCalledWith(
      { _id: 'x' },
      { $set: { label: 'User-Agent Logs' }, $addToSet: { access: { $each: ['View', 'Delete', 'Export'] } } }
    );
  });

  it('renames the old label inside roles so granted roles keep access', async () => {
    const PM = {
      findOne: vi.fn().mockReturnValueOnce(lean({ _id: 'x', pageId: 'txn-user-agent-logs' })),
      create: vi.fn(),
      updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
    };
    const Role = { updateMany: vi.fn(async () => ({ modifiedCount: 1 })) };
    const summary = await ensureTxnUserAgentLogsPage(PM, Role);
    const old = { $in: ['Transaction User-Agent Logs'] };
    expect(Role.updateMany).toHaveBeenCalledWith(
      { 'access.children.title': old },
      { $set: { 'access.$[].children.$[page].title': 'User-Agent Logs' } },
      { arrayFilters: [{ 'page.title': old }], strict: false }
    );
    expect(Role.updateMany).toHaveBeenCalledWith(
      { 'access.title': old },
      { $set: { 'access.$[page].title': 'User-Agent Logs' } },
      { arrayFilters: [{ 'page.title': old }], strict: false }
    );
    expect(summary).toMatch(/roles renamed 2/);
  });
});

describe('txn_ip_audit_logs index migration', () => {
  const { ensureTxnIpAuditLogsIndexes, MIGRATIONS: ALL } = require('../services/startupMigrations');

  it('is registered as a startup migration', () => {
    expect(ALL.some((m) => m.id === '2026-11-03-txn-ip-audit-logs-indexes')).toBe(true);
  });

  it('creates { mid, created_at } and { type, created_at } with fixed names', async () => {
    const collection = { createIndex: vi.fn(async (_k, o) => o.name) };
    const summary = await ensureTxnIpAuditLogsIndexes(collection);
    expect(collection.createIndex).toHaveBeenCalledWith({ mid: 1, created_at: -1 }, { name: 'mid_1_created_at_-1' });
    expect(collection.createIndex).toHaveBeenCalledWith({ type: 1, created_at: -1 }, { name: 'type_1_created_at_-1' });
    expect(summary).toMatch(/mid_1_created_at_-1, type_1_created_at_-1/);
  });
});

describe('Acquirer Status Responses page migrations', () => {
  const {
    ensureAdminPage, removeAdminPage, ensureIndexes, MIGRATIONS: ALL,
    KIBANA_LOGS_PAGE, ACQUIRER_STATUS_RESPONSES_PAGE, TXN_ACQUIRER_STATUS_RESPONSES_INDEXES,
  } = require('../services/startupMigrations');
  const lean = (v) => ({ lean: async () => v, sort() { return this; }, select() { return this; } });

  it('drops the Kibana Logs page migration and runs the removal before the new page', () => {
    const ids = ALL.map((m) => m.id);
    expect(ids).not.toContain('2026-12-08-kibana-logs-page');
    const remove = ids.indexOf('2026-12-15-remove-kibana-logs-page');
    const page = ids.indexOf('2026-12-15-acquirer-status-responses-page');
    expect(remove).toBeGreaterThan(ids.indexOf('2026-11-03-user-agent-logs-page'));
    expect(page).toBeGreaterThan(remove);
    expect(ids).toContain('2026-12-15-txn-acquirer-status-responses-indexes');
  });

  it('removes the Kibana Logs page from permission_master and from both role formats', async () => {
    const PM = { deleteMany: vi.fn(async () => ({ deletedCount: 1 })) };
    const Role = { updateMany: vi.fn(async () => ({ modifiedCount: 1 })) };
    const summary = await removeAdminPage(PM, Role, KIBANA_LOGS_PAGE);
    expect(PM.deleteMany).toHaveBeenCalledWith({
      panel: 'admin',
      $or: [{ pageId: 'kibana-logs' }, { route: '/kibana-logs' }, { label: 'Kibana Logs' }],
    });
    expect(Role.updateMany).toHaveBeenCalledWith(
      { 'access.children.title': 'Kibana Logs' },
      { $pull: { 'access.$[].children': { title: 'Kibana Logs' } } },
      { strict: false }
    );
    expect(Role.updateMany).toHaveBeenCalledWith(
      { 'access.title': 'Kibana Logs' },
      { $pull: { access: { title: 'Kibana Logs' } } },
      { strict: false }
    );
    expect(summary).toMatch(/removed 1 "Kibana Logs" page\(s\); roles updated 2/);
  });

  it('creates the new page under Masters with View / Delete / Export when missing', async () => {
    const PM = {
      findOne: vi.fn().mockReturnValueOnce(lean(null)).mockReturnValueOnce(lean({ order: 77 })),
      create: vi.fn(async () => ({})),
      updateOne: vi.fn(),
    };
    const Role = { updateMany: vi.fn() };
    const summary = await ensureAdminPage(PM, Role, ACQUIRER_STATUS_RESPONSES_PAGE);
    expect(PM.findOne.mock.calls[0][0]).toEqual({
      panel: 'admin',
      $or: [
        { pageId: 'acquirer-status-responses' },
        { route: '/acquirer-status-responses' },
        { label: { $in: ['Acquirer Status Responses'] } },
      ],
    });
    expect(PM.create).toHaveBeenCalledWith(expect.objectContaining({
      panel: 'admin', pageId: 'acquirer-status-responses', parentId: 'grp-masters',
      label: 'Acquirer Status Responses', route: '/acquirer-status-responses',
      access: ['View', 'Delete', 'Export'], order: 78, status: true,
    }));
    expect(Role.updateMany).not.toHaveBeenCalled(); // no old labels to rename
    expect(summary).toMatch(/created/);
  });

  it('only adds missing actions to a row someone already added by hand', async () => {
    const PM = {
      findOne: vi.fn().mockReturnValueOnce(lean({ _id: 'k', pageId: 'acquirer-status-responses' })),
      create: vi.fn(),
      updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
    };
    await ensureAdminPage(PM, null, ACQUIRER_STATUS_RESPONSES_PAGE);
    expect(PM.create).not.toHaveBeenCalled();
    expect(PM.updateOne).toHaveBeenCalledWith(
      { _id: 'k' },
      { $set: { label: 'Acquirer Status Responses' }, $addToSet: { access: { $each: ['View', 'Delete', 'Export'] } } }
    );
  });

  it('creates the { created_at: -1 } index with a fixed name', async () => {
    const collection = { collectionName: 'txn_acquirer_status_responses', createIndex: vi.fn(async (_k, o) => o.name) };
    const summary = await ensureIndexes(collection, TXN_ACQUIRER_STATUS_RESPONSES_INDEXES);
    expect(collection.createIndex).toHaveBeenCalledWith({ created_at: -1 }, { name: 'created_at_-1' });
    expect(summary).toBe('txn_acquirer_status_responses indexes: created_at_-1');
  });
});
