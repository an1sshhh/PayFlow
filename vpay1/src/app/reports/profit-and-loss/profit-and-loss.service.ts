import { Injectable, inject } from '@angular/core';
import { EMPTY, Observable, expand, map, reduce } from 'rxjs';

import { PfChartSlice } from '../../shared/components';
import { ApiResponse, Currency, SelectOption } from '../../shared/models/common.model';
import { DashboardOverview } from '../../shared/models/dashboard.model';
import { Payment, PaymentListQuery, PaymentStatus } from '../../shared/models/payment.model';
import { ApiService, GatewayOptionsService, toData } from '../../shared/services';
import {
  ApiDateRange,
  DATE_PRESETS,
  DatePresetKey,
  fromMinorUnits,
  gatewayLabel,
  rangeDays,
  toCsv,
} from '../../shared/utils';
import {
  PNL_EXPORT_MAX_PAGES,
  PNL_EXPORT_PAGE_SIZE,
  Proration,
  ProrationShare,
  SaveProrationRequest,
} from './profit-and-loss.models';

/** Payments that carry fees: captured, partly or fully refunded. */
export const PNL_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

/** Rows per page (reference panel pages by 10). */
export const PNL_PAGE_SIZE = 10;

/** Longest window the dashboard summary accepts. */
export const PNL_MAX_SUMMARY_DAYS = 92;

export type PnlOutcome = 'Profit' | 'Loss' | 'Break-even';

/** One transaction of the report (amounts in minor units). */
export interface PnlRow {
  id: string;
  orderId: string | null;
  gatewayRef: string | null;
  merchantId: string;
  merchantName: string;
  acquirer: string;
  orderSource: string;
  currency: Currency;
  amount: number;
  /** What PayFlow charged the merchant (total fee). */
  merchantFee: number;
  /** What the acquirer charged PayFlow. */
  acquirerFee: number;
  /** merchantFee - acquirerFee. */
  pnl: number;
  outcome: PnlOutcome;
  /** "Profit INR 12.50", "Loss INR 3.00", "Break-even INR 0.00". */
  pnlLabel: string;
}

/** Summary tiles from `GET /dashboard/overview` (minor units). */
export interface PnlSummary {
  currency: Currency;
  /** Acquirer fee + PayFlow margin: everything charged to merchants. */
  totalMdr: number;
  /** Owed to the acquirers. */
  toBePaid: number;
  /** PayFlow's margin (may be negative). */
  profit: number;
}

/** A line of the 'Merchant' / 'Acquirer Details' side tables. */
export interface PnlGroupRow {
  id: string;
  name: string;
  /** Captured amount. */
  transaction: number;
  /** Merchant table: charges (total fee); acquirer table: to be paid (acquirer fee). */
  fee: number;
  currency: Currency;
}

/**
 * Profit and Loss report: per payment, the fee charged to the merchant against the fee the
 * acquirer charged (`GET /payments`), and the period totals of `GET /dashboard/overview`.
 * PayFlow has no P&L endpoint: the side tables are grouped from the loaded page.
 */
@Injectable({ providedIn: 'root' })
export class ProfitAndLossService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);

  // ── API ──────────────────────────────────────────────────────────────────

  /**
   * `merchantId` null = every merchant. The top bar's merchant is not added: the page's own
   * Merchant filter decides the scope.
   */
  payments(query: PaymentListQuery, merchantId: string | null): Observable<ApiResponse<Payment[]>> {
    return this.api.get<Payment[]>(
      'payments',
      { ...query, ...(merchantId ? { merchantId } : {}) },
      { skipMerchantScope: true },
    );
  }

  overview(
    range: ApiDateRange,
    currency: Currency,
    merchantId: string | null,
  ): Observable<DashboardOverview> {
    return this.api
      .get<DashboardOverview>(
        'dashboard/overview',
        { from: range.from, to: range.to, currency, ...(merchantId ? { merchantId } : {}) },
        { skipMerchantScope: true },
      )
      .pipe(toData());
  }

  acquirerOptions(): Observable<SelectOption[]> {
    return this.gatewayDirectory.loadSelectOptions(null);
  }

  /**
   * Every fee-bearing payment of the filters (Export): pages of 100 read one after another,
   * at most PNL_EXPORT_MAX_PAGES pages.
   */
  allPayments(
    range: ApiDateRange,
    currency: Currency,
    merchantId: string | null,
  ): Observable<Payment[]> {
    const page = (number: number): Observable<ApiResponse<Payment[]>> =>
      this.payments(this.paymentQuery(range, currency, number, PNL_EXPORT_PAGE_SIZE), merchantId);
    return page(1).pipe(
      expand((response) => {
        const current = response.pagination?.currentPage ?? 1;
        const last = Math.min(response.pagination?.totalPages ?? 1, PNL_EXPORT_MAX_PAGES);
        return current < last ? page(current + 1) : EMPTY;
      }),
      reduce<ApiResponse<Payment[]>, Payment[]>(
        (rows, response) => [...rows, ...(response.data ?? [])],
        [],
      ),
    );
  }

  /** Planned: the saved proration of the profit (Set Proration). */
  proration(): Observable<Proration> {
    return this.api
      .get<unknown>('base/getpro/info/proration', null, { skipErrorToast: true })
      .pipe(map((response) => toProration(response.data)));
  }

  /** Planned: saves the proration (create, or update when it has an id). */
  saveProration(body: SaveProrationRequest): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>('base/createProration/proration', body, {
      skipErrorToast: true,
    });
  }

  // ── Queries ──────────────────────────────────────────────────────────────

  paymentQuery(
    range: ApiDateRange,
    currency: Currency,
    page: number,
    limit = PNL_PAGE_SIZE,
  ): PaymentListQuery {
    return {
      page,
      limit,
      sort: '-createdAt',
      status: [...PNL_PAYMENT_STATUSES],
      currency,
      from: range.from,
      to: range.to,
    };
  }

  presetOptions(): SelectOption<DatePresetKey>[] {
    return DATE_PRESETS.map((preset) => ({ value: preset.key, label: preset.label }));
  }

  /** The dashboard refuses windows over 92 days. */
  summaryAllowed(from: string, to: string): boolean {
    return (rangeDays(from, to) ?? 0) <= PNL_MAX_SUMMARY_DAYS;
  }

  // ── Mapping ──────────────────────────────────────────────────────────────

  outcome(pnl: number): PnlOutcome {
    return pnl > 0 ? 'Profit' : pnl < 0 ? 'Loss' : 'Break-even';
  }

  pnlLabel(pnl: number, currency: Currency): string {
    return `${this.outcome(pnl)} ${currency} ${fromMinorUnits(Math.abs(pnl))}`;
  }

  orderSourceLabel(source: string | null | undefined): string {
    if (source === 'api') {
      return 'API';
    }
    if (source === 'panel') {
      return 'Panel';
    }
    return source || '-';
  }

  toRows(
    payments: readonly Payment[],
    merchantNames: ReadonlyMap<string, string>,
    acquirers: readonly SelectOption[],
  ): PnlRow[] {
    return payments.map((payment) => {
      const merchantFee = payment.fees?.totalFee ?? 0;
      const acquirerFee = payment.fees?.gatewayFee ?? 0;
      const pnl = merchantFee - acquirerFee;
      return {
        id: payment.id,
        orderId: payment.orderId,
        gatewayRef: payment.gatewayRef,
        merchantId: payment.merchantId,
        merchantName: merchantNames.get(payment.merchantId) ?? payment.merchantId,
        acquirer: payment.gatewayCode
          ? (acquirers.find((option) => option.value === payment.gatewayCode)?.label ??
            gatewayLabel(payment.gatewayCode))
          : '-',
        orderSource: this.orderSourceLabel(payment.source),
        currency: payment.currency,
        amount: payment.amountCaptured,
        merchantFee,
        acquirerFee,
        pnl,
        outcome: this.outcome(pnl),
        pnlLabel: this.pnlLabel(pnl, payment.currency),
      };
    });
  }

  summary(overview: DashboardOverview): PnlSummary {
    const toBePaid = overview.fees.gatewayFee;
    const profit = overview.fees.platformFee;
    return { currency: overview.currency, totalMdr: toBePaid + profit, toBePaid, profit };
  }

  /** Pie of the merchant charges: acquirer fee against PayFlow's profit (or loss). */
  slices(summary: PnlSummary): PfChartSlice[] {
    if (summary.toBePaid === 0 && summary.profit === 0) {
      return [];
    }
    return [
      { name: 'Acquirer fee', value: summary.toBePaid },
      { name: summary.profit < 0 ? 'Loss' : 'Profit', value: Math.abs(summary.profit) },
    ];
  }

  /** 'Merchant' table: captured amount and charges per merchant of the page. */
  byMerchant(rows: readonly PnlRow[]): PnlGroupRow[] {
    return group(
      rows,
      (row) => [row.merchantId, row.merchantName],
      (row) => row.merchantFee,
    );
  }

  /** 'Acquirer Details' table: captured amount and fees to pay per acquirer of the page. */
  byAcquirer(rows: readonly PnlRow[]): PnlGroupRow[] {
    return group(
      rows,
      (row) => [row.acquirer, row.acquirer],
      (row) => row.acquirerFee,
    );
  }

  total(rows: readonly PnlGroupRow[]): number {
    return rows.reduce((sum, row) => sum + row.fee, 0);
  }

  // ── Export ───────────────────────────────────────────────────────────────

  /** CSV of the report rows (amounts in major units of each row's currency). */
  exportCsv(rows: readonly PnlRow[]): string {
    return toCsv(rows, [
      { key: 'id', label: 'Transaction Id' },
      { key: 'orderId', label: 'Order Id' },
      { key: 'gatewayRef', label: 'Payment Id' },
      { key: 'merchantName', label: 'Merchant' },
      { key: 'acquirer', label: 'Acquirer' },
      { key: 'orderSource', label: 'Order Source' },
      { key: 'currency', label: 'Currency' },
      { key: 'amount', label: 'Amount', format: (row) => fromMinorUnits(row.amount) },
      {
        key: 'merchantFee',
        label: 'Merchant Fee',
        format: (row) => fromMinorUnits(row.merchantFee),
      },
      {
        key: 'acquirerFee',
        label: 'Acquirer Fee',
        format: (row) => fromMinorUnits(row.acquirerFee),
      },
      { key: 'outcome', label: 'Outcome' },
      { key: 'pnl', label: 'P&L', format: (row) => fromMinorUnits(Math.abs(row.pnl)) },
    ]);
  }

  /** 'pandl_report_<from>_<to>.csv' ('YYYY-MM-DD' picker values). */
  exportFileName(from: string, to: string): string {
    return `pandl_report_${from}_${to}.csv`;
  }

  // ── Proration ────────────────────────────────────────────────────────────

  /** Body of the save; percentages are sent as text like the planned endpoint expects. */
  prorationRequest(shares: readonly ProrationShare[], id: string | null): SaveProrationRequest {
    return {
      type: 'proration',
      ...(id ? { _id: id } : {}),
      data: shares.map((share) => ({
        share_name: share.shareName.trim(),
        profit: share.profit === null ? '' : String(share.profit),
        sub_set_proration: share.subShares.map((sub) => ({
          sub_share_name: sub.subShareName.trim(),
          sub_profit: sub.subProfit === null ? '' : String(sub.subProfit),
        })),
      })),
    };
  }

  /** Sum of the share percentages (the form warns above 100). */
  prorationTotal(shares: readonly Pick<ProrationShare, 'profit'>[]): number {
    return shares.reduce((sum, share) => sum + (share.profit ?? 0), 0);
  }
}

// ── Narrowing helpers for the planned proration endpoint (free-form JSON) ──

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function percent(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(text(value));
  return Number.isFinite(parsed) ? parsed : null;
}

/** `{ items: { _id, data: [...] } }` or `{ _id, data: [...] }`. */
export function toProration(data: unknown): Proration {
  const root = asRecord(data);
  const holder = asRecord(root?.['items']) ?? root;
  const list = holder?.['data'];
  const shares = Array.isArray(list) ? list : [];
  return {
    id: text(holder?.['_id']) || text(holder?.['id']) || null,
    shares: shares.map((entry) => {
      const record = asRecord(entry) ?? {};
      const subs = record['sub_set_proration'];
      return {
        shareName: text(record['share_name']),
        profit: percent(record['profit']),
        subShares: (Array.isArray(subs) ? subs : []).map((sub) => {
          const subRecord = asRecord(sub) ?? {};
          return {
            subShareName: text(subRecord['sub_share_name']),
            subProfit: percent(subRecord['sub_profit']),
          };
        }),
      };
    }),
  };
}

function group(
  rows: readonly PnlRow[],
  keyOf: (row: PnlRow) => [string, string],
  feeOf: (row: PnlRow) => number,
): PnlGroupRow[] {
  const groups = new Map<string, PnlGroupRow>();
  for (const row of rows) {
    const [key, name] = keyOf(row);
    const id = `${key}:${row.currency}`;
    const current = groups.get(id) ?? { id, name, transaction: 0, fee: 0, currency: row.currency };
    current.transaction += row.amount;
    current.fee += feeOf(row);
    groups.set(id, current);
  }
  return [...groups.values()].sort((a, b) => b.transaction - a.transaction);
}
