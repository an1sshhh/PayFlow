/**
 * Schedule Reports: frequency / recipient validation, next-run calculation, and the schedule
 * controller's input handling (no database: the model calls are mocked).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

const {
  normalizeFrequency, normalizeRecipients, nextRunAt, frequencyJobs, cronError,
} = require('../reports-server/utils/schedule-frequency');

const daily = (cron = '30 6 * * *') => ({ cronExpression: cron, daily: { enabled: true } });

describe('normalizeFrequency', () => {
  it('requires at least one enabled frequency', () => {
    expect(normalizeFrequency({ daily: { enabled: false } }).error).toMatch(/at least one/);
    expect(normalizeFrequency(null).error).toBe('Frequency is required');
  });

  it('keeps midnight as hour 0 (no fallback to 08:00)', () => {
    const { frequency } = normalizeFrequency({ weekly: { enabled: true, day: 'monday', time: '00:30' } });
    expect(frequency.cronExpression).toBe('30 0 * * 1');
    expect(frequency.weekly.day).toBe('Monday');
    expect(frequency.type).toBe('weekly');
  });

  it('rejects invalid cron values, not just invalid characters', () => {
    expect(normalizeFrequency(daily('99 99 * * *')).error).toMatch(/Invalid cron/);
    expect(normalizeFrequency(daily('0 0 * *')).error).toMatch(/5 fields/);
    expect(normalizeFrequency(daily('')).error).toMatch(/required/);
  });

  it('validates weekly / monthly times, day and date', () => {
    expect(normalizeFrequency({ weekly: { enabled: true, day: 'Funday', time: '08:00' } }).error).toMatch(/day of the week/);
    expect(normalizeFrequency({ weekly: { enabled: true, day: 'Monday', time: '8am' } }).error).toMatch(/HH:mm/);
    expect(normalizeFrequency({ monthly: { enabled: true, date: 31, time: '08:00' } }).error).toMatch(/1 and 28/);
    expect(normalizeFrequency({ monthly: { enabled: true, date: 5, time: '24:00' } }).error).toMatch(/HH:mm/);
  });

  it('keeps the daily cron when daily is on alongside weekly and monthly', () => {
    const { frequency } = normalizeFrequency({
      ...daily('15 7 * * *'),
      weekly: { enabled: true, day: 'Friday', time: '09:00' },
      monthly: { enabled: true, date: 3, time: '10:45' },
    });
    expect(frequency.cronExpression).toBe('15 7 * * *');
    expect(frequencyJobs(frequency).map(j => j.cronExpression)).toEqual(['15 7 * * *', '0 9 * * 5', '45 10 3 * *']);
  });

  it('defaults and validates the timezone', () => {
    expect(normalizeFrequency(daily()).frequency.timezone).toBe('Asia/Kolkata');
    expect(normalizeFrequency({ ...daily(), timezone: 'Mars/Base' }).error).toMatch(/timezone/);
  });

  it('accepts step / range crons', () => {
    expect(cronError('0 */6 * * 1-5')).toBe('');
  });
});

describe('nextRunAt', () => {
  const now = new Date('2026-10-21T10:00:00Z'); // Wed 21 Oct 2026, 15:30 IST

  it('uses the schedule timezone', () => {
    const { frequency } = normalizeFrequency(daily('0 9 * * *')); // 09:00 IST
    expect(nextRunAt(frequency, now).toISOString()).toBe('2026-10-22T03:30:00.000Z');
  });

  it('returns the earliest of all enabled frequencies', () => {
    const { frequency } = normalizeFrequency({
      weekly: { enabled: true, day: 'Thursday', time: '06:00' },
      monthly: { enabled: true, date: 1, time: '06:00' },
    });
    expect(nextRunAt(frequency, now).toISOString()).toBe('2026-10-22T00:30:00.000Z');
  });

  it('handles step expressions', () => {
    const { frequency } = normalizeFrequency(daily('0 */6 * * *'));
    expect(nextRunAt(frequency, now).toISOString()).toBe('2026-10-21T12:30:00.000Z'); // 18:00 IST
  });
});

describe('normalizeRecipients', () => {
  it('trims, lowercases and de-duplicates', () => {
    const { recipients } = normalizeRecipients({ emailIds: [' A@x.com', 'a@X.com', 'b@y.io'] });
    expect(recipients.emailIds).toEqual(['a@x.com', 'b@y.io']);
  });

  it('rejects empty lists and bad addresses', () => {
    expect(normalizeRecipients({ emailIds: [] }).error).toMatch(/required/);
    expect(normalizeRecipients({ emailIds: ['  '] }).error).toMatch(/required/);
    expect(normalizeRecipients({ emailIds: ['not-an-email'] }).error).toMatch(/Invalid recipient/);
  });
});

describe('scheduleController', () => {
  const ReportScheduleConfig = require('../models/report-schedule-config');
  const reportScheduler = require('../reports-server/scheduler/report-scheduler');
  const controller = require('../reports-server/controllers/schedule.controller');

  /** A res double with the responseMiddleware helpers. */
  function mockRes() {
    const res = {};
    for (const fn of ['success', 'created', 'badRequest', 'notFound', 'internalError']) {
      res[fn] = vi.fn((...args) => ({ fn, args }));
    }
    return res;
  }

  afterEach(() => vi.restoreAllMocks());

  it('update: rejects a malformed id before touching the database', async () => {
    const find = vi.spyOn(ReportScheduleConfig, 'findById');
    const res = mockRes();
    await controller.update({ params: { id: 'nope' }, body: {} }, res);
    expect(res.badRequest).toHaveBeenCalledWith('Invalid schedule id');
    expect(find).not.toHaveBeenCalled();
  });

  it('update: only whitelisted fields reach the database', async () => {
    const id = '64b7f0c2a1b2c3d4e5f60718';
    vi.spyOn(ReportScheduleConfig, 'findById').mockReturnValue({ lean: () => Promise.resolve({ _id: id, reportType: 'payment-transactions' }) });
    const update = vi.spyOn(ReportScheduleConfig, 'findByIdAndUpdate').mockResolvedValue({ _id: id, name: 'x' });
    vi.spyOn(reportScheduler, 'addOrUpdateSchedule').mockImplementation(() => {});
    const res = mockRes();

    await controller.update({
      params: { id },
      body: { name: ' Weekly ops ', scheduleId: 'SCH-HACK', executionCount: 999, reportType: 'funnel', docFormat: { pdf: true } },
      user: {},
    }, res);

    const set = update.mock.calls[0][1].$set;
    expect(set).toEqual({ name: 'Weekly ops', docFormat: { pdf: true, csv: false, excel: false } });
    expect(res.success).toHaveBeenCalled();
  });

  it('create: invalid cron is rejected with 400, nothing is saved', async () => {
    const save = vi.spyOn(ReportScheduleConfig.prototype, 'save');
    const res = mockRes();
    await controller.create({
      body: {
        reportType: 'payment-transactions', name: 'S', frequency: daily('61 0 * * *'),
        recipients: { emailIds: ['a@b.co'] }, docFormat: { csv: true },
      },
      user: {},
    }, res);
    expect(res.badRequest.mock.calls[0][0]).toMatch(/Invalid cron/);
    expect(save).not.toHaveBeenCalled();
  });

  it('filter: bounds paging and ignores operator objects', async () => {
    const chain = { sort: () => chain, skip: vi.fn(() => chain), limit: vi.fn(() => chain), lean: () => Promise.resolve([]) };
    const find = vi.spyOn(ReportScheduleConfig, 'find').mockReturnValue(chain);
    vi.spyOn(ReportScheduleConfig, 'countDocuments').mockResolvedValue(0);
    const res = mockRes();

    await controller.filter({ body: { page: '2', limit: 5000, merchant_id: { $ne: null }, status: { $gt: '' } } }, res);

    expect(find.mock.calls[0][0]).toEqual({});
    expect(chain.limit).toHaveBeenCalledWith(100);
    expect(chain.skip).toHaveBeenCalledWith(100);
    expect(res.success.mock.calls[0][0]).toMatchObject({ page: 2, limit: 100, total: 0 });
  });

  it('toggleStatus / trigger accept either the _id or the SCH-xxx id', () => {
    expect(controller.scheduleLookup('64b7f0c2a1b2c3d4e5f60718')).toEqual({ _id: '64b7f0c2a1b2c3d4e5f60718' });
    expect(controller.scheduleLookup('SCH-PAY-1-001')).toEqual({ scheduleId: 'SCH-PAY-1-001' });
  });
});
