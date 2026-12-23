import { Injectable, inject } from '@angular/core';
import { ParamMap } from '@angular/router';
import { Observable, catchError, of, shareReplay } from 'rxjs';

import {
  ApiResponse,
  GatewayOption,
  REFUND_STATUSES,
  Refund,
  RefundListQuery,
  RefundStatus,
  SelectOption,
} from '../shared/models';
import { ApiService, GatewayOptionsService } from '../shared/services';
import {
  DatePresetKey,
  compact,
  gatewayLabel,
  humanize,
  presetRangeValues,
  toApiRange,
  validateDateRange,
} from '../shared/utils';

/** Filters of the Refunds list (dates are pf-date-picker values, 'YYYY-MM-DD'). */
export interface RefundFilters {
  preset: DatePresetKey;
  from: string;
  to: string;
  status: string[];
  gatewayCode: string | null;
  /** Transaction ID (payment id). */
  paymentId: string;
}

export interface RefundPaging {
  page: number;
  limit: number;
  sort: string;
}

export const REFUNDS_PAGE_SIZE = 10;
export const REFUNDS_SORT = '-createdAt';
export const PAYMENT_ID_ERROR = 'A Transaction ID starts with pay_ followed by letters and digits.';

export const REFUND_STATUS_OPTIONS: SelectOption[] = REFUND_STATUSES.map((status) => ({
  value: status,
  label: humanize(status),
}));

const PAYMENT_ID = /^pay_[A-Za-z0-9]{6,40}$/;
const GATEWAY_CODE_TEXT = /^[a-z0-9_]{1,40}$/;
const DATE_VALUE = /^(\d{4}-\d{2}-\d{2})/;

/** Refunds across payments (CONTRACT 13.9). Refunds are created from the transaction view. */
@Injectable({ providedIn: 'root' })
export class RefundsService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);
  private gatewayCache$: Observable<GatewayOption[]> | null = null;

  list(query: RefundListQuery): Observable<ApiResponse<Refund[]>> {
    return this.api.get<Refund[]>('refunds', query);
  }

  /** Acquirer names for the filter and the table; cached, a failure yields an empty list. */
  gateways(): Observable<GatewayOption[]> {
    if (!this.gatewayCache$) {
      this.gatewayCache$ = this.gatewayDirectory.list().pipe(
        catchError(() => {
          this.gatewayCache$ = null;
          return of<GatewayOption[]>([]);
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    return this.gatewayCache$;
  }

  acquirerName(code: string | null | undefined, gateways: readonly GatewayOption[]): string {
    if (!code) {
      return '-';
    }
    return gateways.find((gateway) => gateway.code === code)?.name ?? gatewayLabel(code);
  }

  /** Default filters (entry and Reset): Today, nothing else. */
  todayFilters(now: Date = new Date()): RefundFilters {
    return {
      preset: 'today',
      ...presetRangeValues('today', now),
      status: [],
      gatewayCode: null,
      paymentId: '',
    };
  }

  /** Filters on entry: Today, unless the URL carries filters (deep links). */
  fromParams(params: ParamMap, now: Date = new Date()): RefundFilters {
    const today = this.todayFilters(now);
    const date = (key: string): string | null =>
      DATE_VALUE.exec(params.get(key) ?? '')?.[1] ?? null;
    const from = date('from');
    const to = date('to');
    const gateway = params.get('gatewayCode');
    return {
      preset: from || to ? 'custom' : 'today',
      from: from ?? to ?? today.from,
      to: to ?? today.to,
      status: (params.get('status') ?? '')
        .split(',')
        .map((status) => status.trim())
        .filter((status) => REFUND_STATUSES.includes(status as RefundStatus)),
      gatewayCode: gateway && GATEWAY_CODE_TEXT.test(gateway) ? gateway : null,
      paymentId: (params.get('paymentId') ?? '').trim(),
    };
  }

  /** Why the filters cannot be searched, or null. */
  validate(filters: RefundFilters): string | null {
    return (
      validateDateRange(filters.from, filters.to) ??
      (this.isPaymentId(filters.paymentId) ? null : PAYMENT_ID_ERROR)
    );
  }

  /** Empty, or something that looks like a payment id (anything else is rejected by the API). */
  isPaymentId(value: string): boolean {
    const text = value.trim();
    return text === '' || PAYMENT_ID.test(text);
  }

  buildQuery(
    filters: RefundFilters,
    paging: RefundPaging,
    now: Date = new Date(),
  ): RefundListQuery {
    const range = toApiRange(filters.from, filters.to, now);
    const query: RefundListQuery = {
      page: paging.page,
      limit: paging.limit,
      sort: paging.sort,
      from: range?.from,
      to: range?.to,
      paymentId: filters.paymentId.trim() || undefined,
      status: filters.status.length ? (filters.status as RefundStatus[]) : undefined,
      gatewayCode: filters.gatewayCode ?? undefined,
    };
    return compact(query) as RefundListQuery;
  }
}
