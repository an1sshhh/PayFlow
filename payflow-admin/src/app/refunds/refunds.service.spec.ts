import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap } from '@angular/router';

import { PAYMENT_ID_ERROR, RefundsService } from './refunds.service';

describe('RefundsService', () => {
  // 16 Dec 2026, 15:30 IST.
  const NOW = new Date('2026-12-16T10:00:00.000Z');
  let service: RefundsService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(RefundsService);
  });

  it('starts on Today and reads deep-link filters from the URL', () => {
    expect(service.fromParams(convertToParamMap({}), NOW)).toEqual({
      preset: 'today',
      from: '2026-12-16',
      to: '2026-12-16',
      status: [],
      gatewayCode: null,
      paymentId: '',
    });
    expect(
      service.fromParams(
        convertToParamMap({ status: 'FAILED,NOPE', paymentId: ' pay_abc123 ', from: '2026-12-01' }),
        NOW,
      ),
    ).toMatchObject({
      preset: 'custom',
      from: '2026-12-01',
      to: '2026-12-16',
      status: ['FAILED'],
      paymentId: 'pay_abc123',
    });
  });

  it('builds the refunds query with IST day boundaries (end exclusive, capped at now)', () => {
    const filters = {
      ...service.todayFilters(NOW),
      from: '2026-12-01',
      status: ['PROCESSED'],
      gatewayCode: 'razorpay',
      paymentId: 'pay_abc123',
    };
    expect(service.buildQuery(filters, { page: 1, limit: 10, sort: '-createdAt' }, NOW)).toEqual({
      page: 1,
      limit: 10,
      sort: '-createdAt',
      from: '2026-11-30T18:30:00.000Z',
      to: '2026-12-16T10:00:00.000Z',
      status: ['PROCESSED'],
      gatewayCode: 'razorpay',
      paymentId: 'pay_abc123',
    });
  });

  it('validates the date range and the Transaction ID', () => {
    const today = service.todayFilters(NOW);
    expect(service.validate(today)).toBeNull();
    expect(service.validate({ ...today, from: '' })).toBe(
      'Please select both a From and a To date.',
    );
    expect(service.validate({ ...today, paymentId: 'order-1' })).toBe(PAYMENT_ID_ERROR);
  });
});
