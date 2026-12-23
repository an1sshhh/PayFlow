import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { PfTableColumn } from '../shared/components';
import { ApiResponse } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  BinListFilterBody,
  BinListFilterData,
  BinListFilterQuery,
  BinListFilters,
  BinListPage,
  BinRecord,
  BinRow,
} from './bin-list.models';

/** Planned endpoint: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;
const LIST_ENDPOINT = 'base/filter';
const LIST_FIELDS = ['digits', 'type', 'brand', 'bank', 'updatedAt'];

export const BIN_LIST_PAGE_SIZE = 10;
export const BIN_LIST_PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
export const BIN_LIST_DEFAULT_SORT = '-updatedAt';
export const NOT_AVAILABLE = 'NA';

export const EMPTY_BIN_FILTERS: BinListFilters = { digits: '', type: '', brand: '' };

export const BIN_LIST_COLUMNS: PfTableColumn<BinRow>[] = [
  { key: 'digits', label: 'Digits', sortable: true, mono: true },
  { key: 'type', label: 'Type', sortable: true },
  { key: 'brand', label: 'Brand', sortable: true },
  { key: 'bank', label: 'Bank', sortable: true, hideOn: 'mobile' },
];

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** `/text/` pattern the list endpoint matches as a case-sensitive "contains". */
function pattern(text: string): string {
  return `/${escapeRegex(text)}/`;
}

/** Digits are matched exactly: a number when the input is numeric, the text otherwise. */
function digitsFilter(text: string): number | string {
  const value = Number(text);
  return Number.isFinite(value) ? value : text;
}

export function buildFilterQuery(filters: BinListFilters): BinListFilterQuery {
  const query: BinListFilterQuery = {};
  const digits = filters.digits.trim();
  const type = filters.type.trim();
  const brand = filters.brand.trim();
  if (digits) {
    query.digits = digitsFilter(digits);
  }
  if (brand) {
    query.brand = pattern(brand);
  }
  if (type) {
    query.type = pattern(type);
  }
  return query;
}

/** pf-table sort (`'-field'` / `'field'`) -> `sortby` + `sortdirection`. */
export function parseSort(sort: string): { sortby: string; sortdirection: 1 | -1 } {
  return sort.startsWith('-')
    ? { sortby: sort.slice(1), sortdirection: -1 }
    : { sortby: sort, sortdirection: 1 };
}

export function buildFilterBody(
  filters: BinListFilters,
  page: number,
  pageSize: number,
  sort: string,
): BinListFilterBody {
  return {
    model: 'binlist',
    filters: buildFilterQuery(filters),
    ...parseSort(sort),
    page: Math.max(0, page - 1),
    pagesize: pageSize,
    fields: LIST_FIELDS,
  };
}

function textOrNa(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return NOT_AVAILABLE;
  }
  const text = String(value).trim();
  return text || NOT_AVAILABLE;
}

export function toBinRow(record: BinRecord): BinRow {
  return {
    _id: record._id,
    digits: textOrNa(record.digits),
    type: textOrNa(record.type),
    brand: textOrNa(record.brand),
    bank: textOrNa(record.bank),
    updatedAt: record.updatedAt ?? null,
  };
}

function readPage(response: ApiResponse<BinListFilterData | BinRecord[] | null>): BinListPage {
  const data = response.data;
  const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
  const fallbackTotal = !Array.isArray(data) && typeof data?.total === 'number' ? data.total : items.length;
  return {
    rows: items.map(toBinRow),
    total: response.pagination?.totalItems ?? fallbackTotal,
  };
}

@Injectable({ providedIn: 'root' })
export class BinListService {
  private readonly api = inject(ApiService);

  list(body: BinListFilterBody): Observable<BinListPage> {
    return this.api
      .post<BinListFilterData | BinRecord[] | null>(LIST_ENDPOINT, body, QUIET)
      .pipe(map(readPage));
  }
}
