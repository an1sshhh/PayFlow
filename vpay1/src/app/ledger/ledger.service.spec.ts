import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { LedgerTransaction, MerchantBalance } from '../shared/models/ledger.model';
import { LedgerService } from './ledger.service';

const FEE_ENTRY: LedgerTransaction = {
  id: 'ltx_fee',
  type: 'PAYMENT_FEE',
  idempotencyKey: 'payment_fee:pay_1',
  currency: 'INR',
  lines: [
    {
      accountId: 'acc_g',
      accountCode: 'gateway_receivable:razorpay:INR',
      direction: 'CREDIT',
      amount: 10000,
    },
    {
      accountId: 'acc_m',
      accountCode: 'merchant_payable:mer_1:INR',
      direction: 'DEBIT',
      amount: 11250,
    },
    { accountId: 'acc_r', accountCode: 'platform_revenue:INR', direction: 'CREDIT', amount: 1250 },
  ],
  totalAmount: 11250,
  description: 'Fees for payment pay_1',
  merchantId: 'mer_1',
  gatewayCode: 'razorpay',
  paymentId: 'pay_1',
  refundId: null,
  settlementId: null,
  metadata: {},
  postedAt: '2026-01-31T09:30:00.000Z',
  createdAt: '2026-01-31T09:30:00.000Z',
};

describe('LedgerService', () => {
  let service: LedgerService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(LedgerService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lists debit lines first and splits amounts into debit / credit columns', () => {
    const rows = service.journalLines(FEE_ENTRY);
    expect(rows.map((row) => [row.direction, row.debit, row.credit])).toEqual([
      ['DEBIT', 11250, null],
      ['CREDIT', null, 10000],
      ['CREDIT', null, 1250],
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
    expect(rows[0].accountLabel).toBe('Merchant payable - mer_1 (INR)');
    expect(rows[1].accountLabel).toBe('Gateway receivable - Razorpay (INR)');
    expect(rows[2].accountLabel).toBe('Platform revenue (INR)');
  });

  it('sums both sides of a journal entry in integer minor units', () => {
    expect(service.journalTotals(FEE_ENTRY)).toEqual({
      debits: 11250,
      credits: 11250,
      balanced: true,
    });
    const broken = { ...FEE_ENTRY, lines: FEE_ENTRY.lines.slice(0, 2) };
    expect(service.journalTotals(broken)).toEqual({
      debits: 11250,
      credits: 10000,
      balanced: false,
    });
  });

  it('maps the balance, falling back when available / pending are absent', () => {
    const base: MerchantBalance = {
      merchantId: 'mer_1',
      currency: 'INR',
      accountId: 'acc_m',
      balance: 388750,
      totalCredits: 500000,
      totalDebits: 111250,
      lastPostedAt: null,
    };
    expect(
      service.toBalanceView({ ...base, availableBalance: 300000, pendingBalance: 88750 }),
    ).toMatchObject({
      balance: 388750,
      available: 300000,
      pending: 88750,
      hasAccount: true,
    });
    expect(service.toBalanceView({ ...base, accountId: null })).toMatchObject({
      available: 388750,
      pending: 0,
      hasAccount: false,
    });
  });

  it('turns a search into the matching reference filter', () => {
    expect(service.referenceFilter(' pay_abc ')).toEqual({ paymentId: 'pay_abc' });
    expect(service.referenceFilter('ref_abc')).toEqual({ refundId: 'ref_abc' });
    expect(service.referenceFilter('stl_abc')).toEqual({ settlementId: 'stl_abc' });
    expect(service.referenceFilter('something')).toEqual({});
  });

  it('describes a journal entry for the View Ledger Entry modal', () => {
    expect(service.paymentType(FEE_ENTRY)).toBe('Debit');
    expect(
      service.paymentType({
        ...FEE_ENTRY,
        lines: FEE_ENTRY.lines.filter((line) => !line.accountCode.startsWith('merchant_payable:')),
      }),
    ).toBeNull();
    expect(service.entryReference(FEE_ENTRY)).toBe('pay_1');
    expect(service.entryReference({ ...FEE_ENTRY, paymentId: null })).toBe('ltx_fee');

    const items = service.entryItems(FEE_ENTRY, 'Test Merchant');
    const byLabel = new Map(items.map((item) => [item.label, item.value]));
    expect(byLabel.get('Message')).toBe('Fees for payment pay_1');
    expect(byLabel.get('Merchant')).toBe('Test Merchant');
    expect(byLabel.get('Transaction ID')).toBe('pay_1');
    expect(byLabel.get('Payment type')).toBe('Debit');
    expect(byLabel.get('Amount')).toBe(11250);
    expect(byLabel.get('Balance')).toBe('Debits = credits');
    expect(byLabel.get('Transaction date')).toBe('2026-01-31T09:30:00.000Z');
  });

  it('sends csv filters for journal entries', async () => {
    const result = firstValueFrom(
      service.listTransactions({
        page: 1,
        limit: 20,
        sort: '-postedAt',
        type: ['PAYMENT_CAPTURE', 'REFUND'],
        currency: 'INR',
      }),
    );
    const request = http.expectOne(
      (req) => req.url === `${environment.apiUrl}/ledger/transactions`,
    );
    expect(request.request.params.toString()).toBe(
      'page=1&limit=20&sort=-postedAt&type=PAYMENT_CAPTURE,REFUND&currency=INR',
    );
    request.flush({ status: true, message: 'OK', data: [FEE_ENTRY], error: null });
    expect((await result).data).toHaveLength(1);
  });
});
