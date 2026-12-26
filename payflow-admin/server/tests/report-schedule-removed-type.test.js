/**
 * Saved schedules can name a report type this server no longer has. They must be
 * skipped, not run: a failed run is retried every 5 minutes.
 */
const reportScheduler = require('../reports-server/scheduler/report-scheduler');
const scheduleController = require('../reports-server/controllers/schedule.controller');
const ReportScheduleConfig = require('../models/report-schedule-config');

const REMOVED = ['recon-transaction', 'recon-txn-audit-logs', 'recon-txn-compare', 'enbd-eod'];
const AVAILABLE = ['transactions', 'payment-transactions', 'order-transaction', 'funnel', 'summary'];
const schedule = (reportType) => ({
  scheduleId: `SCH-${reportType}`, name: reportType, reportType, status: 'active',
  frequency: { daily: { enabled: true, time: '03:00' }, timezone: 'Asia/Kolkata' },
});

afterEach(() => {
  reportScheduler.stopAll();
  vi.restoreAllMocks();
});

describe('schedules of a removed report type', () => {
  it('are skipped on load while the others are scheduled', async () => {
    vi.spyOn(ReportScheduleConfig, 'find').mockResolvedValue([...REMOVED, ...AVAILABLE].map(schedule));
    await reportScheduler.loadSchedules();
    expect([...reportScheduler.scheduledJobs.keys()]).toEqual(AVAILABLE.map((t) => `SCH-${t}`));
  });

  it.each(REMOVED)('%s cannot be triggered by hand', async (reportType) => {
    vi.spyOn(ReportScheduleConfig, 'findOne').mockResolvedValue(schedule(reportType));
    const execute = vi.spyOn(reportScheduler, 'executeSchedule').mockResolvedValue();
    const res = { badRequest: vi.fn(), success: vi.fn(), notFound: vi.fn(), internalError: vi.fn() };
    await scheduleController.trigger({ params: { scheduleId: 'SCH-1' }, body: {} }, res);
    expect(res.badRequest).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });
});
