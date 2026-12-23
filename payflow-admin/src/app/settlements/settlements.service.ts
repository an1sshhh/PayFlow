import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { ApiResponse, CURRENCIES, Currency, SelectOption } from '../shared/models/common.model';
import {
  GatewayOption,
  GatewayTransaction,
  GatewayTxnStatus,
} from '../shared/models/gateway.model';
import {
  GenerateSettlementRequest,
  PendingSettlement,
  Settlement,
  SettlementItem,
  SettlementItemListQuery,
  SettlementListQuery,
} from '../shared/models/settlement.model';
import { ApiRequestOptions, ApiService, GatewayOptionsService, toData } from '../shared/services';
import { gatewayLabel, toApiRange } from '../shared/utils';
import {
  SettleSettlementRequest,
  SettlementBankAccount,
  SettlementPayoutType,
} from './settlements.models';

/** Rows per page of every settlement list (reference panel pages by 10). */
export const SETTLEMENT_PAGE_SIZE = 10;

/** What a settlement pays out: captured payments and processed refunds not settled yet. */
export const UNSETTLED_STATUSES: readonly GatewayTxnStatus[] = ['CAPTURED', 'PROCESSED'];

export type SettlementTab = 'unsettled' | 'settled';

/** The filter row shared by both tabs ('YYYY-MM-DD' picker values). */
export interface SettlementFilterValue {
  from: string;
  to: string;
  gatewayCode: string | null;
  currency: Currency;
}

/** Query of `GET /gateways/:code/transactions` for the unsettled rows. */
export interface UnsettledTransactionQuery {
  page: number;
  limit: number;
  sort: string;
  settled: false;
  status: GatewayTxnStatus[];
  from?: string;
  to?: string;
}

/** The three totals of a settlement (minor units). */
export interface SettlementTotals {
  /** Gross captured. */
  transactionAmount: number;
  /** Gross minus the acquirer's fees. */
  settlementAmount: number;
  /** What is paid out: gross - fees - refunds. */
  netAmount: number;
}

/** Prefill of the New Settlement form (the 'Settle' row action passes acquirer and currency). */
export interface NewSettlementPrefill {
  from: string;
  to: string;
  gatewayCode: string | null;
  currency: Currency;
}

/**
 * Acquirer settlements (`/core/settlements`, CONTRACT 12.5, 13.12) and the acquirer's unsettled
 * transactions (`/core/gateways/:code/transactions?settled=false`). Staff read, super admins
 * generate. One settlement covers every unsettled transaction of one acquirer and currency up to
 * its period end: there is no per-merchant or per-transaction selection.
 */
@Injectable({ providedIn: 'root' })
export class SettlementsService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);

  // ── API ──────────────────────────────────────────────────────────────────

  list(query: SettlementListQuery): Observable<ApiResponse<Settlement[]>> {
    return this.api.get<Settlement[]>('settlements', query);
  }

  pending(currency: Currency, options: ApiRequestOptions = {}): Observable<PendingSettlement[]> {
    return this.api
      .get<PendingSettlement[]>('settlements/pending', { currency }, options)
      .pipe(toData());
  }

  get(settlementId: string, options: ApiRequestOptions = {}): Observable<Settlement> {
    return this.api.get<Settlement>(`settlements/${settlementId}`, null, options).pipe(toData());
  }

  items(
    settlementId: string,
    query: SettlementItemListQuery,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<SettlementItem[]>> {
    return this.api.get<SettlementItem[]>(`settlements/${settlementId}/items`, query, options);
  }

  generate(
    body: GenerateSettlementRequest,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<Settlement>> {
    return this.api.post<Settlement>('settlements/generate', body, options);
  }

  unsettledTransactions(
    gatewayCode: string,
    query: UnsettledTransactionQuery,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<GatewayTransaction[]>> {
    return this.api.get<GatewayTransaction[]>(
      `gateways/${encodeURIComponent(gatewayCode)}/transactions`,
      query,
      options,
    );
  }

  /** Planned: bank accounts a settlement of this acquirer can be paid into. */
  bankAccounts(gatewayCode: string): Observable<SettlementBankAccount[]> {
    return this.api
      .post<unknown>(
        'base/filter',
        {
          model: 'settlement_bank_account',
          filters: { gatewayCode },
          sortby: 'updatedAt',
          page: 0,
          pagesize: 100,
          sortdirection: -1,
          fields: ['name', 'acc_no'],
        },
        { skipErrorToast: true },
      )
      .pipe(map((response) => listOf(response.data).map(toBankAccount)));
  }

  /** Planned: records how a settlement was paid out ('Approve' of Edit Settlement). */
  settle(settlementId: string, body: SettleSettlementRequest): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>(
      `base/settlement/${encodeURIComponent(settlementId)}/settle`,
      body,
      { skipErrorToast: true },
    );
  }

  /** Approve body; null while a bank payout has no account. */
  settleRequest(value: {
    settlementType: string | number | boolean | null;
    bankAccount: string | number | boolean | null;
    note: string;
  }): SettleSettlementRequest | null {
    const type = typeof value.settlementType === 'string' ? value.settlementType : '';
    if (type !== 'BANK' && type !== 'PAYOUT' && type !== 'MANUAL') {
      return null;
    }
    const account = typeof value.bankAccount === 'string' ? value.bankAccount : '';
    if (type === 'BANK' && !account) {
      return null;
    }
    return {
      settlement_type: type as SettlementPayoutType,
      bankaccount: type === 'BANK' ? account : '',
      note: value.note.trim(),
    };
  }

  /** Acquirer picker (`GET /gateways/options`); an unreachable list leaves the picker empty. */
  acquirerOptions(): Observable<SelectOption[]> {
    return this.gatewayDirectory
      .listOrEmpty()
      .pipe(map((options) => this.toAcquirerOptions(options)));
  }

  // ── Queries ──────────────────────────────────────────────────────────────

  /** Settled tab: `GET /settlements` (from / to on the generation date). */
  settledQuery(
    filters: SettlementFilterValue,
    page: number,
    limit = SETTLEMENT_PAGE_SIZE,
  ): SettlementListQuery {
    const range = toApiRange(filters.from, filters.to);
    return {
      page,
      limit,
      sort: '-createdAt',
      currency: filters.currency,
      ...(filters.gatewayCode ? { gatewayCode: filters.gatewayCode } : {}),
      ...(range ? { from: range.from, to: range.to } : {}),
    };
  }

  /** Unsettled tab with an acquirer: its captured payments and processed refunds not settled yet. */
  unsettledQuery(
    filters: Pick<SettlementFilterValue, 'from' | 'to'>,
    page: number,
    limit = SETTLEMENT_PAGE_SIZE,
  ): UnsettledTransactionQuery {
    const range = toApiRange(filters.from, filters.to);
    return {
      page,
      limit,
      sort: '-createdAt',
      settled: false,
      status: [...UNSETTLED_STATUSES],
      ...(range ? { from: range.from, to: range.to } : {}),
    };
  }

  /** Body of `POST /settlements/generate`: everything up to the end of the To Date (capped at now). */
  generateRequest(value: NewSettlementPrefill): GenerateSettlementRequest | null {
    const range = toApiRange(value.from, value.to);
    if (!range || !value.gatewayCode) {
      return null;
    }
    return { gatewayCode: value.gatewayCode, currency: value.currency, periodEnd: range.to };
  }

  // ── Mapping ──────────────────────────────────────────────────────────────

  toAcquirerOptions(options: readonly GatewayOption[]): SelectOption[] {
    return [...options]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((option) => ({
        value: option.code,
        label: option.name || gatewayLabel(option.code),
        ...(option.enabled ? {} : { description: 'Disabled' }),
      }));
  }

  currencyOptions(): SelectOption<Currency>[] {
    return CURRENCIES.map((currency) => ({ value: currency, label: currency }));
  }

  /** Name of an acquirer from the loaded options, else a readable form of its code. */
  acquirerName(code: string | null | undefined, options: readonly SelectOption[]): string {
    if (!code) {
      return '-';
    }
    return options.find((option) => option.value === code)?.label ?? gatewayLabel(code);
  }

  /** Acquirers with something to settle first, then by code. */
  sortPending(rows: readonly PendingSettlement[]): PendingSettlement[] {
    return [...rows].sort((a, b) => {
      const aEmpty = this.hasPending(a) ? 0 : 1;
      const bEmpty = this.hasPending(b) ? 0 : 1;
      return aEmpty - bEmpty || a.gatewayCode.localeCompare(b.gatewayCode);
    });
  }

  hasPending(row: Pick<PendingSettlement, 'paymentCount' | 'refundCount'> | null): boolean {
    return !!row && row.paymentCount + row.refundCount > 0;
  }

  totals(source: Pick<Settlement, 'grossAmount' | 'feeAmount' | 'netAmount'>): SettlementTotals {
    return {
      transactionAmount: source.grossAmount,
      settlementAmount: source.grossAmount - source.feeAmount,
      netAmount: source.netAmount,
    };
  }

  /** "3 of 12 records", "1 of 1 record" (the report page's count line). */
  recordsLabel(shown: number, total: number | null): string {
    const count = total ?? shown;
    return `${shown} of ${count} ${count === 1 ? 'record' : 'records'}`;
  }
}

// ── Narrowing helpers for planned endpoints (free-form JSON) ────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function listOf(data: unknown): unknown[] {
  if (Array.isArray(data)) {
    return data;
  }
  const items = asRecord(data)?.['items'];
  return Array.isArray(items) ? items : [];
}

function toBankAccount(entry: unknown): SettlementBankAccount {
  const record = asRecord(entry) ?? {};
  return {
    id: text(record['_id']) || text(record['id']),
    name: text(record['name']),
    accountNumber: text(record['acc_no']) || text(record['accountNumber']),
  };
}
