/** Removing pages from the menu and from saved roles (services/startupMigrations.js). */
import { describe, it, expect, vi } from 'vitest';

const {
  removeAdminPages, removeMerchantPage, REMOVED_PAGES, REMOVED_GROUP, MIS_REPORTS_PAGE, ACQUIRER_COPY_PAGE, ACQUIRER_COPY_GROUP,
  SFTP_LOGS_PAGE, RATE_REPORT_PAGES, WEB_ANALYTICS_PAGE, DUPLICATE_AND_UNUSED_PAGES,
} = require('../services/startupMigrations');
const { side } = require('../middleware/acccess');

const page = (title, granted = true) => ({ title, access: [{ name: 'View', access: granted }] });
const run = async (roles, pages = REMOVED_PAGES, group = REMOVED_GROUP) => {
  const PM = { deleteMany: vi.fn(async () => ({ deletedCount: 10 })) };
  const Role = { find: () => ({ lean: async () => roles }), updateOne: vi.fn(async () => ({})) };
  const summary = await removeAdminPages(PM, Role, pages, group);
  return { PM, Role, summary };
};

describe('removeAdminPages', () => {
  it('deletes only the named admin pages and the Registrations group', async () => {
    const { PM } = await run([]);
    const filter = PM.deleteMany.mock.calls[0][0];
    expect(filter.panel).toBe('admin');
    expect(filter.pageId.$in).toEqual(['grp-registrations', ...REMOVED_PAGES.map((p) => p.pageId)]);
  });

  it('keeps the other pages of a role', async () => {
    const { Role } = await run([{ _id: 'r1', name: 'Ops', access: [
      { title: 'Registrations', children: [page('New Requests')] },
      { title: 'Masters', children: [page('Offers'), page('Bin List')] },
    ] }]);
    expect(Role.updateOne.mock.calls[0][1].$set.access).toEqual([{ title: 'Masters', children: [page('Bin List')] }]);
  });

  it('leaves a role alone when only removed pages are granted, and names it', async () => {
    const { Role, summary } = await run([{ _id: 'r1', name: 'Onboarding', access: [
      { title: 'Registrations', children: [page('New Requests')] },
      { title: 'Masters', children: [page('Bin List', false)] },
    ] }]);
    expect(Role.updateOne).not.toHaveBeenCalled();
    expect(summary).toContain('Onboarding');
  });

  it('takes out Merchant Acquirer Copy with its own group, and nothing else', async () => {
    const { PM, Role } = await run([{ _id: 'r1', name: 'Ops', access: [
      { title: 'Merchant Acquirer Copy', children: [page('Merchant Acquirer Copy')] },
      { title: 'Masters', children: [page('Bin List')] },
    ] }], [ACQUIRER_COPY_PAGE], ACQUIRER_COPY_GROUP);
    expect(PM.deleteMany.mock.calls[0][0].pageId.$in).toEqual(['grp-merchant-acquirer-copy', 'merchant-acquirer-copy']);
    expect(Role.updateOne.mock.calls[0][1].$set.access).toEqual([{ title: 'Masters', children: [page('Bin List')] }]);
  });

  it('without a group, deletes only the pages', async () => {
    const { PM } = await run([], [MIS_REPORTS_PAGE], null);
    expect(PM.deleteMany.mock.calls[0][0].pageId.$in).toEqual(['reports-server-mis-reports']);
  });

  it('takes out Reports → Transactions but keeps Payments → Transactions', async () => {
    const { Role } = await run([
      { _id: 'r1', name: 'Nested', access: [
        { title: 'Payments', children: [page('Transactions')] },
        { title: 'Reports', children: [page('Transactions'), page('Scheduler'), page('Subscriptions')] },
      ] },
      { _id: 'r2', name: 'Flat', access: [page('Transactions'), page('Funnel Report')] },
    ], DUPLICATE_AND_UNUSED_PAGES, null);
    expect(Role.updateOne.mock.calls[0][1].$set.access).toEqual([
      { title: 'Payments', children: [page('Transactions')] },
      { title: 'Reports', children: [page('Subscriptions')] },
    ]);
    // Without the group the two pages look the same, so the title stays.
    expect(Role.updateOne.mock.calls[1][1].$set.access).toEqual([page('Transactions')]);
  });

  it('the menu has the job scheduler, and the old reports only under Reports Server', () => {
    const routes = side().flatMap((g) => g.children.map((c) => c.route));
    expect(routes).toContain('/configurations/scheduler');
    expect(routes).toEqual(expect.arrayContaining(['/transactions', '/reports/profit-and-loss', '/reports/subscriptions', '/reports-server/view']));
    for (const r of ['/reports/transactions', '/reports/scheduler', '/scheduler-config', '/acquirer-status-responses']) expect(routes).not.toContain(r);
  });

  it('generic reads follow the report to Reports Server; the User-Agent Logs stay protected', () => {
    const { READ_ACCESS, WRITE_ACCESS } = require('../utils/modelPolicy');
    expect(READ_ACCESS.order_model).toEqual(['View Reports', 'Transactions']);
    expect(READ_ACCESS.webhook_data).toEqual(['View Reports']);
    expect(READ_ACCESS.webhook).toEqual([]);
    expect(READ_ACCESS.txn_ip_audit_logs).toEqual(['User-Agent Logs']);
    expect(WRITE_ACCESS.txn_ip_audit_logs).toEqual([]);
  });

  it('the startup seed does not put the pages back', () => {
    const labels = side().flatMap((g) => [g.label, ...g.children.map((c) => c.label)]);
    for (const l of ['Registrations', ...[...REMOVED_PAGES, MIS_REPORTS_PAGE, ACQUIRER_COPY_PAGE, SFTP_LOGS_PAGE, ...RATE_REPORT_PAGES, WEB_ANALYTICS_PAGE].map((p) => p.label)]) expect(labels).not.toContain(l);
    expect(labels).toEqual(expect.arrayContaining(['Merchant List', 'Report Config', 'SMTP Configuration']));
  });
});

describe('removeMerchantPage', () => {
  it('deletes only the named page of the merchant panel', async () => {
    const PM = { deleteMany: vi.fn(async () => ({ deletedCount: 1 })) };
    await removeMerchantPage(PM, 'reports_sftp_scheduler');
    expect(PM.deleteMany).toHaveBeenCalledWith({ panel: 'merchant', pageId: 'reports_sftp_scheduler' });
  });

  it('the startup seed does not put SFTP Scheduler back, and keeps the other reports', () => {
    const ids = require('../middleware/merchantAccess').menus().find((m) => m.id === 'reports').submenu.map((s) => s.id);
    expect(ids).not.toContain('reports_sftp_scheduler');
    expect(ids).toEqual(expect.arrayContaining(['report_transactions', 'report_settlements', 'reports_recon_txn_report']));
  });
});
