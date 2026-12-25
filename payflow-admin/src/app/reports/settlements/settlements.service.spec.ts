import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../environments/environment';
import { PendingSettlement } from '../../shared/models/settlement.model';
import { SETTLEMENT_PAGE_SIZE, SettlementsService } from './settlements.service';

const PENDING: PendingSettlement = {
  gatewayCode: 'razorpay',
  currency: 'INR',
  paymentCount: 3,
  refundCount: 1,
  grossAmount: 300000,
  feeAmount: 6000,
  refundAmount: 50000,
  netAmount: 244000,
};

describe('SettlementsService', () => {
  let service: SettlementsService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(SettlementsService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('builds the settled query from the filter row (IST days, page size 10)', () => {
    const query = service.settledQuery(
      { from: '2026-01-01', to: '2026-01-31', gatewayCode: 'razorpay', currency: 'USD' },
      2,
    );
    expect(query).toEqual({
      page: 2,
      limit: SETTLEMENT_PAGE_SIZE,
      sort: '-createdAt',
      currency: 'USD',
      gatewayCode: 'razorpay',
      from: '2025-12-31T18:30:00.000Z',
      to: '2026-01-31T18:30:00.000Z',
    });
    expect(
      service.settledQuery({ from: '', to: '', gatewayCode: null, currency: 'INR' }, 1),
    ).toEqual({ page: 1, limit: SETTLEMENT_PAGE_SIZE, sort: '-createdAt', currency: 'INR' });
  });

  it('lists an acquirer unsettled captured payments and processed refunds', async () => {
    const result = firstValueFrom(
      service.unsettledTransactions(
        'razorpay',
        service.unsettledQuery({ from: '2026-01-01', to: '2026-01-01' }, 1),
      ),
    );
    const request = http.expectOne(
      (req) => req.url === `${environment.apiUrl}/gateways/razorpay/transactions`,
    );
    expect(request.request.params.toString()).toBe(
      'page=1&limit=10&sort=-createdAt&settled=false&status=CAPTURED,PROCESSED' +
        '&from=2025-12-31T18:30:00.000Z&to=2026-01-01T18:30:00.000Z',
    );
    request.flush({ status: true, message: 'OK', data: [], error: null });
    expect((await result).data).toEqual([]);
  });

  it('settles everything up to the end of the To Date, never after now', () => {
    const body = service.generateRequest({
      from: '2026-01-01',
      to: '2026-01-15',
      gatewayCode: 'razorpay',
      currency: 'INR',
    });
    expect(body).toEqual({
      gatewayCode: 'razorpay',
      currency: 'INR',
      periodEnd: '2026-01-15T18:30:00.000Z',
    });
    expect(
      service.generateRequest({
        from: '2026-01-01',
        to: '',
        gatewayCode: 'razorpay',
        currency: 'INR',
      }),
    ).toBeNull();
    expect(
      service.generateRequest({
        from: '2026-01-01',
        to: '2026-01-02',
        gatewayCode: null,
        currency: 'INR',
      }),
    ).toBeNull();
  });

  it('computes the three settlement totals in minor units', () => {
    expect(service.totals(PENDING)).toEqual({
      transactionAmount: 300000,
      settlementAmount: 294000,
      netAmount: 244000,
    });
  });

  it('puts acquirers with something to settle first', () => {
    const empty: PendingSettlement = {
      ...PENDING,
      gatewayCode: 'acquirer_a',
      paymentCount: 0,
      refundCount: 0,
    };
    expect(service.sortPending([empty, PENDING]).map((row) => row.gatewayCode)).toEqual([
      'razorpay',
      'acquirer_a',
    ]);
    expect(service.hasPending(empty)).toBe(false);
    expect(service.hasPending(null)).toBe(false);
  });

  it('reads acquirer names from /gateways/options', async () => {
    const result = firstValueFrom(service.acquirerOptions());
    const request = http.expectOne(`${environment.apiUrl}/gateways/options`);
    request.flush({
      status: true,
      message: 'OK',
      data: [{ code: 'razorpay', name: 'Razorpay', enabled: true }],
      error: null,
    });
    const options = await result;
    expect(options).toEqual([{ value: 'razorpay', label: 'Razorpay' }]);
    expect(service.acquirerName('razorpay', options)).toBe('Razorpay');
    expect(service.acquirerName('acquirer_two', options)).toBe('Acquirer two');
    expect(service.recordsLabel(3, 12)).toBe('3 of 12 records');
    expect(service.recordsLabel(1, 1)).toBe('1 of 1 record');
    expect(service.recordsLabel(0, 0)).toBe('0 of 0 records');
  });
});
