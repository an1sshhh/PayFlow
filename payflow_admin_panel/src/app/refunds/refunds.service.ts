import { Injectable, inject } from '@angular/core';
import { ParamMap, Params } from '@angular/router';
import { Observable } from 'rxjs';

import {
  ApiResponse,
  GATEWAY_CODES,
  REFUND_STATUSES,
  Refund,
  RefundListQuery,
  RefundStatus,
  SelectOption,
} from '../shared/models';
import { ApiService } from '../shared/services';
import {
  compact,
  gatewayLabel,
  humanize,
  toIsoEndOfDayExclusive,
  toIsoStartOfDay,
} from '../shared/utils';

/** Raw values of the refunds filter form (dates as yyyy-mm-dd). */
export interface RefundFilterValue {
  paymentId: string;
  status: string[];
  gatewayCode: string | null;
  from: string;
  to: string;
}

export interface RefundPaging {
  page: number;
  limit: number;
  sort: string;
}

export const EMPTY_REFUND_FILTERS: RefundFilterValue = {
  paymentId: '',
  status: [],
  gatewayCode: null,
  from: '',
  to: '',
};

export const REFUND_STATUS_OPTIONS: SelectOption[] = REFUND_STATUSES.map((status) => ({
  value: status,
  label: humanize(status),
}));

export const REFUND_GATEWAY_OPTIONS: SelectOption[] = GATEWAY_CODES.map((code) => ({
  value: code,
  label: gatewayLabel(code),
}));

const SORT_FIELDS = ['createdAt', 'amount'];
const DEFAULT_SORT = '-createdAt';
const DEFAULT_LIMIT = 20;

/** Refunds across payments (CONTRACT 13.9). Refunds are created from the payment page. */
@Injectable({ providedIn: 'root' })
export class RefundsService {
  private readonly api = inject(ApiService);

  list(query: RefundListQuery): Observable<ApiResponse<Refund[]>> {
    return this.api.get<Refund[]>('refunds', query);
  }

  buildQuery(filters: RefundFilterValue, paging: RefundPaging): RefundListQuery {
    const query: RefundListQuery = {
      page: paging.page,
      limit: paging.limit,
      sort: paging.sort,
      paymentId: filters.paymentId.trim() || undefined,
      status: filters.status.length ? (filters.status as RefundStatus[]) : undefined,
      gatewayCode: filters.gatewayCode ?? undefined,
      from: toIsoStartOfDay(filters.from),
      to: toIsoEndOfDayExclusive(filters.to),
    };
    return compact(query) as RefundListQuery;
  }

  /** A payment id filter must look like a payment id; anything else is rejected by the API. */
  isPaymentId(value: string): boolean {
    const text = value.trim();
    return text === '' || /^pay_[A-Za-z0-9]{6,40}$/.test(text);
  }

  fromParams(params: ParamMap): { filters: RefundFilterValue; paging: RefundPaging } {
    const statuses = (params.get('status') ?? '')
      .split(',')
      .filter((status): status is RefundStatus => REFUND_STATUSES.includes(status as RefundStatus));
    const gateway = params.get('gatewayCode');
    const page = Number(params.get('page'));
    const limit = Number(params.get('limit'));
    const sort = params.get('sort') ?? '';
    return {
      filters: {
        paymentId: params.get('paymentId') ?? '',
        status: statuses,
        gatewayCode:
          gateway && (GATEWAY_CODES as readonly string[]).includes(gateway) ? gateway : null,
        from: params.get('from') ?? '',
        to: params.get('to') ?? '',
      },
      paging: {
        page: Number.isInteger(page) && page > 0 ? page : 1,
        limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : DEFAULT_LIMIT,
        sort: SORT_FIELDS.includes(sort.replace(/^-/, '')) ? sort : DEFAULT_SORT,
      },
    };
  }

  toParams(filters: RefundFilterValue, paging: RefundPaging): Params {
    return {
      paymentId: filters.paymentId.trim() || null,
      status: filters.status.join(',') || null,
      gatewayCode: filters.gatewayCode || null,
      from: filters.from || null,
      to: filters.to || null,
      page: paging.page > 1 ? paging.page : null,
      limit: paging.limit !== DEFAULT_LIMIT ? paging.limit : null,
      sort: paging.sort !== DEFAULT_SORT ? paging.sort : null,
    };
  }

  activeFilterCount(filters: RefundFilterValue): number {
    return [
      filters.paymentId.trim(),
      filters.status.length,
      filters.gatewayCode,
      filters.from,
      filters.to,
    ].filter(Boolean).length;
  }
}
