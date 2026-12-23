import { Injectable, inject } from '@angular/core';
import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { PfTableColumn } from '../shared/components';
import { ApiResponse, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  CardSchemaListData,
  CardSchemaListRequest,
  CardSchemaRegex,
  CardSchemaRow,
  CardSchemaSaveRequest,
  CardSchemaStatus,
  CardSchemaStatusFilter,
} from './card-schema-registry.models';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

/** The page loads every entry once and filters in memory. */
const LIST_PAGE_SIZE = 1000;
export const CARD_SCHEMA_PAGE_SIZE = 10;
export const CARD_SCHEMA_NAME_MAX = 100;

export const CARD_SCHEMA_STATUS_OPTIONS: SelectOption<CardSchemaStatus>[] = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

export const CARD_SCHEMA_STATUS_FILTER_OPTIONS: SelectOption<CardSchemaStatusFilter>[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

export const CARD_SCHEMA_COLUMNS: PfTableColumn<CardSchemaRow>[] = [
  { key: 'name', label: 'Scheme name' },
  { key: 'regex', label: 'Regex pattern', mono: true, copyable: true },
  { key: 'description', label: 'Description', emptyText: '-', hideOn: 'mobile' },
  { key: 'status', label: 'Status', type: 'badge', badgeMapping: { Active: 'success', Inactive: 'neutral' } },
];

export const CARD_SCHEMA_ACTIONS_COLUMN: PfTableColumn<CardSchemaRow> = {
  key: 'actions',
  label: '',
  type: 'action',
  align: 'right',
};

/** Regex Pattern: must compile as a regular expression. */
export const validRegexValidator: ValidatorFn = (control: AbstractControl<string>): ValidationErrors | null => {
  const value = (control.value ?? '').trim();
  if (!value) {
    return null;
  }
  try {
    new RegExp(value);
    return null;
  } catch {
    return { regex: 'Invalid regex pattern' };
  }
};

/** Search on name or regex, then the status filter (same as the list's filter bar). */
export function filterCardSchemas(
  rows: readonly CardSchemaRow[],
  term: string,
  status: CardSchemaStatusFilter | null,
): CardSchemaRow[] {
  const search = term.trim().toLowerCase();
  return rows.filter((row) => {
    if (search && !row.name.toLowerCase().includes(search) && !row.regex.toLowerCase().includes(search)) {
      return false;
    }
    return !status || status === 'all' || row.statusRaw === status;
  });
}

/** Masters > Card Schema Registry: `card-schema-regex/*` endpoints and row mapping. */
@Injectable({ providedIn: 'root' })
export class CardSchemaRegistryService {
  private readonly api = inject(ApiService);

  list(): Observable<CardSchemaRow[]> {
    const body: CardSchemaListRequest = {
      page: 1,
      pagesize: LIST_PAGE_SIZE,
      sortby: 'name',
      sortdirection: 1,
      filters: {},
    };
    return this.api.post<CardSchemaListData>('card-schema-regex/list', body, QUIET).pipe(
      map((response) => {
        const data = response.data;
        const items = Array.isArray(data) ? data : (data?.items ?? []);
        return items.map((item) => this.toRow(item));
      }),
    );
  }

  create(body: CardSchemaSaveRequest): Observable<ApiResponse<CardSchemaRegex>> {
    return this.api.post<CardSchemaRegex>('card-schema-regex/create', body, QUIET);
  }

  update(id: string, body: CardSchemaSaveRequest): Observable<ApiResponse<CardSchemaRegex>> {
    return this.api.put<CardSchemaRegex>(`card-schema-regex/${encodeURIComponent(id)}`, body, QUIET);
  }

  /** Soft delete: the entry becomes inactive and is hidden from merchant configurations. */
  deactivate(id: string): Observable<ApiResponse<unknown>> {
    return this.api.delete<unknown>(`card-schema-regex/${encodeURIComponent(id)}`, null, QUIET);
  }

  toRow(item: CardSchemaRegex): CardSchemaRow {
    const statusRaw: CardSchemaStatus = item.status === 'inactive' ? 'inactive' : 'active';
    return {
      id: item._id,
      name: item.name ?? '',
      regex: item.regex ?? '',
      description: item.description ?? '',
      status: statusRaw === 'active' ? 'Active' : 'Inactive',
      statusRaw,
      updatedBy: item.updated_by_name ?? item.created_by_name ?? '',
      updatedAt: item.updatedAt ?? item.createdAt ?? '',
    };
  }
}
