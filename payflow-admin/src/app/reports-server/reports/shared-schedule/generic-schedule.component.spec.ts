import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { GenericScheduleComponent } from './generic-schedule.component';
import { ReportsApiService } from '../../services/reports-api.service';
import { ReportTemplateService } from '../../services/report-template.service';
import { ApiService } from '../../../shared/services/api.service';

const MERCHANTS = [
  { _id: 'm1', name: 'Alpha', mid: 'MID1' },
  { _id: 'm2', name: 'Beta', mid: 'MID2' },
];

/** A saved weekly schedule, as the list API returns it. */
const savedWeekly = () => ({
  _id: 's1', scheduleId: 'SCH-PAY-1', reportType: 'payment-transactions', name: 'Alpha - Payment', status: 'active',
  frequency: {
    type: 'weekly', cronExpression: '0 8 * * 5', timezone: 'Asia/Kolkata',
    daily: { enabled: false }, weekly: { enabled: true, day: 'Friday', time: '08:00' }, monthly: { enabled: false, date: 1, time: '08:00' },
  },
  recipients: { emailIds: ['ops@example.com'] },
  docFormat: { csv: true, pdf: false, excel: false },
  filters: { merchant_id: 'm1', merchant_name: 'Alpha', mid: 'MID1' },
});

describe('GenericScheduleComponent', () => {
  const setup = async (opts: { list?: unknown; failList?: boolean } = {}) => {
    const reportsApi = {
      filterSchedules: vi.fn(() => (opts.failList ? throwError(() => new Error('down')) : of(opts.list ?? { data: { items: [savedWeekly()], total: 1 } }))),
      createSchedule: vi.fn(() => of({ status: true, data: {} })),
      updateSchedule: vi.fn(() => of({ status: true, data: {} })),
      deleteSchedule: vi.fn(() => of({ status: true })),
      getScheduleById: vi.fn(),
      getScheduleLogs: vi.fn(() => of({ data: { items: [], total: 0 } })),
    };
    const api = {
      post: vi.fn(() => of({ data: { items: MERCHANTS } })),
      get: vi.fn(() => of({ data: [{ tmp_code: 'TPL_A' }] })),
    };
    await TestBed.configureTestingModule({
      imports: [GenericScheduleComponent],
      providers: [
        { provide: ReportsApiService, useValue: reportsApi },
        { provide: ApiService, useValue: api },
        { provide: ReportTemplateService, useValue: { list: () => of([]) } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(GenericScheduleComponent);
    fixture.componentRef.setInput('reportType', 'payment-transactions');
    fixture.componentRef.setInput('reportLabel', 'Payment Transactions');
    fixture.detectChanges();
    // The mocks are synchronous; whenStable would also wait out a toast's 6s auto-hide timer.
    if (!opts.failList) await fixture.whenStable();
    return { fixture, comp: fixture.componentInstance, reportsApi, el: fixture.nativeElement as HTMLElement };
  };

  it('builds the merchant filter from every merchant, not just the current page', async () => {
    const { comp } = await setup();
    expect(comp.filterMerchantOptions.map(o => o.itemName)).toEqual(['All Merchants', 'Alpha', 'Beta']);
  });

  it('shows every enabled frequency with its time in the table', async () => {
    const { el } = await setup();
    expect(el.textContent).toContain('Weekly Fri 08:00');
  });

  it('shows an error state (not "No schedules found") when the list fails to load', async () => {
    // The failed load fires an error toast, which arms a 6s setTimeout to hide it.
    // Fake timers keep that pending macrotask from blocking fixture stabilization.
    vi.useFakeTimers();
    try {
      const { comp, el, fixture } = await setup({ failList: true });
      fixture.detectChanges();
      expect(comp.loadFailed).toBe(true);
      expect(el.textContent).toContain('Could not load the schedules');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('edit: changing the form then cancelling leaves the table row unchanged', async () => {
    const { comp } = await setup();
    const row = comp.items[0];
    comp.openEdit(row);
    comp.toggleFrequency('monthly');
    comp.form.docFormat!.pdf = true;
    comp.closeModal();
    expect(row.frequency.monthly.enabled).toBe(false);
    expect(row.docFormat?.pdf).toBe(false);
  });

  it('edit: keeps the merchant name when the merchant list does not have it', async () => {
    const { comp } = await setup();
    comp.openEdit({ ...comp.items[0], merchant_id: 'gone', merchant_name: 'Old Merchant' });
    expect(comp.selectedMerchantOption).toEqual({ id: 'gone', itemName: 'Old Merchant' });
  });

  it('midnight stays 00:xx in the weekly cron (no 08:00 fallback)', async () => {
    const { comp } = await setup();
    comp.openAdd();
    comp.onWeeklyTimeChange('00:30');
    expect(comp.weeklyCronHint).toBe('30 0 * * 1');
  });

  it('enabling Daily after Weekly keeps the daily cron, and sends weekly from its own time', async () => {
    const { comp, reportsApi } = await setup();
    comp.openAdd();
    comp.onMerchantSelect('m1');
    comp.toggleFrequency('weekly');           // Daily + Weekly
    comp.onWeeklyDaySelect('Friday');
    comp.onWeeklyTimeChange('09:15');
    comp.emailInput = 'Team@Example.com';    // typed, not added: still counted
    comp.save();

    expect(reportsApi.createSchedule).toHaveBeenCalledTimes(1);
    const payload = (reportsApi.createSchedule.mock.calls[0] as unknown[])[0] as Record<string, any>;
    expect(payload['frequency'].cronExpression).toBe('0 0 * * *');
    const weekly = payload['frequency'].weekly;
    expect([weekly.enabled, weekly.day, weekly.time]).toEqual([true, 'Friday', '09:15']);
    expect(payload['frequency'].timezone).toBe('Asia/Kolkata');
    expect(payload['recipients'].emailIds).toEqual(['team@example.com']);
  });

  it('weekly-only: sends the weekly cron as the single cron', async () => {
    const { comp, reportsApi } = await setup();
    comp.openAdd();
    comp.onMerchantSelect('m1');
    comp.toggleFrequency('daily');            // off
    comp.toggleFrequency('weekly');           // on
    comp.form.recipients = { emailIds: ['a@b.co'] };
    comp.save();
    const payload = (reportsApi.createSchedule.mock.calls[0] as unknown[])[0] as Record<string, any>;
    expect(payload['frequency'].cronExpression).toBe('0 8 * * 1');
  });

  it('rejects out-of-range cron values before calling the API', async () => {
    const { comp, reportsApi } = await setup();
    comp.openAdd();
    comp.onMerchantSelect('m1');
    comp.form.recipients = { emailIds: ['a@b.co'] };
    comp.onCronExpressionChange('99 99 * * *');
    comp.save();
    expect(comp.cronExpressionError).toMatch(/between 0 and 59/);
    expect(reportsApi.createSchedule).not.toHaveBeenCalled();
  });

  it('a string status from the select keeps the select showing it', async () => {
    const { comp } = await setup();
    comp.openAdd();
    comp.onStatusSelect('paused');
    expect(comp.form.status).toBe('paused');
    expect(comp.selectedStatusOption).toEqual({ id: 'paused', itemName: 'Paused' });
  });
});
