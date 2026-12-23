import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { BadgeTone, PfTableColumn } from '../shared/components';
import { ApiResponse } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  SchedulerFilterBody,
  SchedulerFilterData,
  SchedulerRun,
  SchedulerRunPage,
  SchedulerRunRow,
} from './scheduler-config.models';

/** Planned endpoint: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;

const LIST_ENDPOINT = 'base/filter';

export const SCHEDULER_PAGE_SIZE = 10;
export const SCHEDULER_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/** Run status badges: done green, running blue, waiting info, stopped neutral, failed navy (never red). */
export const SCHEDULER_STATUS_TONES: Partial<Record<string, BadgeTone>> = {
  Completed: 'success',
  Running: 'primary',
  Pending: 'info',
  Stopped: 'neutral',
  Failed: 'navy',
};

export const SCHEDULER_COLUMNS: PfTableColumn<SchedulerRunRow>[] = [
  { key: 'createdAt', label: 'Started at', type: 'date', dateFormat: 'precise' },
  { key: 'finishedIn', label: 'Finished in', align: 'right' },
  { key: 'orders', label: 'Orders', type: 'number', align: 'right' },
  { key: 'statusLabel', label: 'Status', type: 'badge', badgeMapping: SCHEDULER_STATUS_TONES },
];

export function buildFilterBody(page: number, pageSize: number): SchedulerFilterBody {
  return {
    model: 'webhook',
    filters: {},
    sortby: '_id',
    page,
    pagesize: pageSize,
    sortdirection: -1,
    fields: [],
  };
}

/** Milliseconds as "850ms" or "12.40s"; text is shown as it is. */
export function formatFinishedTime(finishedIn: number | string | null | undefined): string {
  if (finishedIn === null || finishedIn === undefined || finishedIn === '') {
    return 'N/A';
  }
  if (typeof finishedIn === 'number') {
    return finishedIn > 1000 ? `${(finishedIn / 1000).toFixed(2)}s` : `${finishedIn}ms`;
  }
  return String(finishedIn);
}

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function toSchedulerRow(run: SchedulerRun): SchedulerRunRow {
  const status = run.status ?? '';
  return {
    _id: run._id,
    createdAt: run.createdAt ?? null,
    finishedIn: formatFinishedTime(run.finishedIn),
    orders: typeof run.orders === 'number' ? run.orders : null,
    status,
    statusLabel: status ? titleCase(status) : 'Unknown',
  };
}

function readPage(response: ApiResponse<SchedulerFilterData | SchedulerRun[] | null>): SchedulerRunPage {
  const data = response.data;
  if (Array.isArray(data)) {
    return { items: data, total: response.pagination?.totalItems ?? data.length };
  }
  // Some list answers carry `items` / `total` next to the envelope instead of in `data`.
  const bare = response as unknown as SchedulerFilterData;
  const items = Array.isArray(data?.items) ? data.items : Array.isArray(bare.items) ? bare.items : [];
  const total =
    typeof data?.total === 'number'
      ? data.total
      : typeof bare.total === 'number'
        ? bare.total
        : (response.pagination?.totalItems ?? items.length);
  return { items, total };
}

@Injectable({ providedIn: 'root' })
export class SchedulerConfigService {
  private readonly api = inject(ApiService);

  list(body: SchedulerFilterBody): Observable<SchedulerRunPage> {
    return this.api
      .post<SchedulerFilterData | SchedulerRun[] | null>(LIST_ENDPOINT, body, QUIET)
      .pipe(map(readPage));
  }
}
