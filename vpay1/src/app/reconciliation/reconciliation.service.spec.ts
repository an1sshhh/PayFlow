import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { Discrepancy } from '../shared/models/reconciliation.model';
import { DISCREPANCY_TYPE_INFO, ReconciliationService } from './reconciliation.service';

const AMOUNT_MISMATCH: Discrepancy = {
  id: 'dsc_1',
  reportId: 'rec_1',
  gatewayCode: 'razorpay',
  type: 'AMOUNT_MISMATCH',
  severity: 'HIGH',
  status: 'OPEN',
  entityType: 'PAYMENT',
  paymentId: 'pay_1',
  refundId: null,
  merchantId: 'mer_1',
  gatewayTransactionId: 'gtx_1',
  gatewayRef: 'order_1',
  gatewayRefundRef: null,
  internal: { amount: 500000, status: 'CAPTURED', fee: 10000 },
  gateway: { amount: 499900, status: 'CAPTURED', fee: 10000 },
  differenceAmount: -100,
  description: 'Gateway captured 4999.00 but PayFlow recorded 5000.00',
  resolutionNote: null,
  resolvedBy: null,
  resolvedAt: null,
  createdAt: '2026-01-31T09:30:00.000Z',
  updatedAt: '2026-01-31T09:30:00.000Z',
};

describe('ReconciliationService', () => {
  let service: ReconciliationService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(ReconciliationService);
  });

  it('compares PayFlow and gateway values field by field', () => {
    const rows = service.comparison(AMOUNT_MISMATCH);
    expect(rows.map((row) => [row.id, row.differs])).toEqual([
      ['amount', true],
      ['status', false],
      ['fee', false],
    ]);
    expect(rows[0].internal).toContain('5,000.00');
    expect(rows[0].gateway).toContain('4,999.00');
  });

  it('shows a side with no record as "Not recorded"', () => {
    const missing = {
      ...AMOUNT_MISMATCH,
      type: 'MISSING_GATEWAY' as const,
      gateway: { amount: null, status: null, fee: null },
    };
    expect(service.sideSummary(missing.gateway)).toBe('Not recorded');
    expect(service.comparison(missing)[1]).toMatchObject({
      gateway: 'Not recorded',
      differs: true,
    });
  });

  it('offers the status transitions an admin can make', () => {
    expect(service.nextStatuses('OPEN')).toEqual(['RESOLVED', 'IGNORED']);
    expect(service.nextStatuses('RESOLVED')).toEqual(['OPEN', 'IGNORED']);
    expect(service.nextStatuses('IGNORED')).toEqual(['OPEN', 'RESOLVED']);
  });

  it('labels every discrepancy type and treats QUEUED / RUNNING as active', () => {
    expect(DISCREPANCY_TYPE_INFO).toHaveLength(7);
    expect(service.typeLabel('MISSING_GATEWAY')).toBe('Missing in acquirer');
    expect(service.typeLabel('MISSING_INTERNAL')).toBe('Missing internally');
    expect(service.typeLabel('DUPLICATE_GATEWAY')).toBe('Duplicate');
    expect(service.isActive('QUEUED')).toBe(true);
    expect(service.isActive('RUNNING')).toBe(true);
    expect(service.isActive('COMPLETED')).toBe(false);
  });

  it('validates the run period like the reference panel, at most 31 days', () => {
    expect(service.validatePeriod('', '2026-12-02')).toBe(
      'Please select both a From and a To date.',
    );
    expect(service.validatePeriod('2026-12-03', '2026-12-02')).toBe(
      'From date cannot be after To date.',
    );
    expect(service.validatePeriod('2026-11-01', '2026-12-01')).toBeNull();
    expect(service.validatePeriod('2026-11-01', '2026-12-02')).toBe(
      'A run covers at most 31 days.',
    );
  });

  it('marks each field TRUE, FALSE or - for the Recon Status column', () => {
    expect(service.matchFlags(AMOUNT_MISMATCH)).toEqual({
      amount: 'FALSE',
      fee: 'TRUE',
      status: 'TRUE',
    });
    expect(
      service.matchFlags({
        ...AMOUNT_MISMATCH,
        type: 'MISSING_GATEWAY',
        gateway: { amount: null, status: null, fee: null },
      }),
    ).toEqual({ amount: '-', fee: '-', status: '-' });
  });

  it('filters the loaded runs on their run date (IST days) and names the acquirers', () => {
    const report = (id: string, createdAt: string) => ({
      id,
      gatewayCodes: [],
      periodStart: createdAt,
      periodEnd: createdAt,
      status: 'COMPLETED' as const,
      summary: null,
      error: null,
      triggeredBy: null,
      jobId: null,
      startedAt: null,
      completedAt: null,
      createdAt,
      updatedAt: createdAt,
    });
    const reports = [
      report('rec_1', '2026-12-10T19:00:00.000Z'), // 11 Dec IST
      report('rec_2', '2026-12-10T10:00:00.000Z'), // 10 Dec IST
    ];
    expect(service.filterByRunDate(reports, '2026-12-11', '2026-12-11').map((r) => r.id)).toEqual([
      'rec_1',
    ]);
    expect(service.filterByRunDate(reports, '', '')).toHaveLength(2);
    expect(service.acquirerNames({ gatewayCodes: [] }, [])).toBe('All acquirers');
    expect(
      service.acquirerNames({ gatewayCodes: ['razorpay'] }, [
        { value: 'razorpay', label: 'Razorpay' },
      ]),
    ).toBe('Razorpay');
  });

  describe('acquirer sync', () => {
    it('posts the period to /reconciliation/sync and reads the per-gateway outcome', async () => {
      const http = TestBed.inject(HttpTestingController);
      const now = new Date('2026-12-12T10:00:00.000Z');
      // IST calendar days: 5 Dec 00:00 IST to the start of 13 Dec IST, capped at now.
      const body = service.periodRequest('2026-12-05', '2026-12-12', [], now);
      expect(body).toEqual({
        periodStart: '2026-12-04T18:30:00.000Z',
        periodEnd: '2026-12-12T10:00:00.000Z',
      });
      expect(service.periodRequest('2026-12-01', '2026-12-02', ['razorpay'], now)).toEqual({
        gatewayCodes: ['razorpay'],
        periodStart: '2026-11-30T18:30:00.000Z',
        periodEnd: '2026-12-02T18:30:00.000Z',
      });
      expect(service.periodRequest('', '2026-12-02', [], now)).toBeNull();
      if (!body) {
        throw new Error('expected a period');
      }

      const result = firstValueFrom(service.syncTransactions(body, { skipErrorToast: true }));
      const request = http.expectOne(`${environment.apiUrl}/reconciliation/sync`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual(body);
      request.flush({
        status: true,
        message: 'Gateway transactions synchronized',
        data: {
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          results: [{ gatewayCode: 'razorpay', status: 'SKIPPED', reason: 'not configured' }],
        },
        error: null,
      });
      const response = await result;
      expect(service.syncLines(response.data.results)).toEqual([
        {
          gatewayCode: 'razorpay',
          name: 'Razorpay',
          status: 'SKIPPED',
          text: 'Skipped: not configured',
        },
      ]);
      expect(service.syncTone(response.data.results)).toBe('info');
      http.verify();
    });

    it('describes synced and failed acquirers', () => {
      const lines = service.syncLines([
        { gatewayCode: 'razorpay', status: 'SYNCED', payments: 1, refunds: 2, requests: 3 },
        { gatewayCode: 'acquirer_two', status: 'FAILED', reason: 'HTTP 500' },
      ]);
      expect(lines.map((line) => line.text)).toEqual([
        '1 payment and 2 refunds read from the acquirer',
        'Failed: HTTP 500',
      ]);
      expect(service.syncTone([{ gatewayCode: 'razorpay', status: 'SYNCED' }])).toBe('success');
      expect(
        service.syncTone([
          { gatewayCode: 'razorpay', status: 'SYNCED' },
          { gatewayCode: 'acquirer_two', status: 'FAILED' },
        ]),
      ).toBe('warning');
      expect(service.syncLines(null)).toEqual([]);
    });

    it('sends syncFirst with a run', async () => {
      const http = TestBed.inject(HttpTestingController);
      const result = firstValueFrom(service.run({ syncFirst: false }));
      const request = http.expectOne(`${environment.apiUrl}/reconciliation/run`);
      expect(request.request.body).toEqual({ syncFirst: false });
      request.flush({ status: true, message: 'Queued', data: { id: 'rec_1' }, error: null });
      expect((await result).message).toBe('Queued');
      http.verify();
    });
  });
});
