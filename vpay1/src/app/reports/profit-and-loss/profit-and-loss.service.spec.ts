import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../environments/environment';
import { DashboardOverview } from '../../shared/models/dashboard.model';
import { Payment } from '../../shared/models/payment.model';
import { ProfitAndLossService } from './profit-and-loss.service';

function payment(id: string, merchantId: string, totalFee: number, gatewayFee: number): Payment {
  return {
    id,
    merchantId,
    orderId: `order_${id}`,
    amount: 100000,
    currency: 'INR',
    amountAuthorized: 100000,
    amountCaptured: 100000,
    amountRefunded: 0,
    amountRefundPending: 0,
    status: 'CAPTURED',
    method: 'card',
    methodDetails: {
      cardNetwork: null,
      cardLast4: null,
      upiVpa: null,
      bankCode: null,
      walletProvider: null,
    },
    captureMode: 'auto',
    customer: { name: null, email: null, phone: null },
    description: null,
    metadata: {},
    gatewayCode: 'razorpay',
    gatewayRef: `gw_${id}`,
    nextAction: null,
    returnUrl: null,
    routing: null,
    attemptCount: 1,
    fees: { totalFee, gatewayFee, platformFee: totalFee - gatewayFee },
    failure: null,
    idempotencyKey: null,
    source: 'api',
    createdBy: null,
    authorizedAt: null,
    capturedAt: null,
    failedAt: null,
    cancelledAt: null,
    refundedAt: null,
    version: 1,
    createdAt: '2026-01-31T09:30:00.000Z',
    updatedAt: '2026-01-31T09:30:00.000Z',
  } as unknown as Payment;
}

describe('ProfitAndLossService', () => {
  let service: ProfitAndLossService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(ProfitAndLossService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('labels profit, loss and break-even with the amount, never by colour alone', () => {
    expect(service.pnlLabel(1250, 'INR')).toBe('Profit INR 12.50');
    expect(service.pnlLabel(-300, 'USD')).toBe('Loss USD 3.00');
    expect(service.pnlLabel(0, 'INR')).toBe('Break-even INR 0.00');
  });

  it('maps payments to rows and groups the page per merchant and acquirer', () => {
    const rows = service.toRows(
      [
        payment('pay_1', 'mer_1', 2500, 2000),
        payment('pay_2', 'mer_1', 1500, 2000),
        payment('pay_3', 'mer_2', 2000, 2000),
      ],
      new Map([['mer_1', 'Merchant One']]),
      [{ value: 'razorpay', label: 'Razorpay' }],
    );
    expect(rows.map((row) => [row.merchantName, row.pnl, row.outcome])).toEqual([
      ['Merchant One', 500, 'Profit'],
      ['Merchant One', -500, 'Loss'],
      ['mer_2', 0, 'Break-even'],
    ]);
    expect(rows[0]).toMatchObject({
      gatewayRef: 'gw_pay_1',
      acquirer: 'Razorpay',
      orderSource: 'API',
      merchantFee: 2500,
      acquirerFee: 2000,
    });

    const merchants = service.byMerchant(rows);
    expect(merchants.map((row) => [row.name, row.transaction, row.fee])).toEqual([
      ['Merchant One', 200000, 4000],
      ['mer_2', 100000, 2000],
    ]);
    expect(service.total(merchants)).toBe(6000);
    const acquirers = service.byAcquirer(rows);
    expect(acquirers).toHaveLength(1);
    expect(acquirers[0]).toMatchObject({ name: 'Razorpay', transaction: 300000, fee: 6000 });
  });

  it('turns the dashboard fees into Total MDR, To be paid and Profit', () => {
    const overview = {
      currency: 'INR',
      fees: { gatewayFee: 6000, platformFee: 1500 },
    } as DashboardOverview;
    const summary = service.summary(overview);
    expect(summary).toEqual({ currency: 'INR', totalMdr: 7500, toBePaid: 6000, profit: 1500 });
    expect(service.slices(summary)).toEqual([
      { name: 'Acquirer fee', value: 6000 },
      { name: 'Profit', value: 1500 },
    ]);
    expect(service.slices({ ...summary, toBePaid: 0, profit: 0 })).toEqual([]);
  });

  it('asks for fee-bearing payments of the chosen merchant, not the top bar merchant', async () => {
    const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' };
    const result = firstValueFrom(service.payments(service.paymentQuery(range, 'INR', 1), 'mer_1'));
    const request = http.expectOne((req) => req.url === `${environment.apiUrl}/payments`);
    expect(request.request.params.toString()).toBe(
      'page=1&limit=10&sort=-createdAt&status=CAPTURED,PARTIALLY_REFUNDED,REFUNDED&currency=INR' +
        '&from=2026-01-01T00:00:00.000Z&to=2026-01-02T00:00:00.000Z&merchantId=mer_1',
    );
    request.flush({ status: true, message: 'OK', data: [], error: null });
    expect((await result).data).toEqual([]);
    expect(service.summaryAllowed('2026-01-01', '2026-03-31')).toBe(true);
    expect(service.summaryAllowed('2026-01-01', '2026-04-30')).toBe(false);
  });
});
