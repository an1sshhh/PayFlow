import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { ApiResponse } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import { asRecord } from './merchant.utils';

/** Planned endpoints: the tabs render their own errors and the api-pending banner. */
export const PLANNED = { skipErrorToast: true, skipMerchantScope: true } as const;

/**
 * Calls of the merchant configuration tabs whose API is planned (no backend yet). Every call
 * fails with `ROUTE_NOT_FOUND` until the endpoint exists; the tabs then show the api-pending
 * banner and work unchanged once it does.
 */
/** Activity-log action of a merchant document save. */
export type MerchantSaveAction = 'Update' | 'Delete';

@Injectable({ providedIn: 'root' })
export class MerchantConfigService {
  private readonly api = inject(ApiService);

  /** GET a merchant document; `key` picks a nested object of `data` (e.g. `merchantdata`). */
  getDoc(endpoint: string, key?: string): Observable<Record<string, unknown>> {
    return this.api.get<unknown>(endpoint, null, PLANNED).pipe(
      map((response) => {
        const data = asRecord(response.data);
        return key ? asRecord(data[key] ?? data) : data;
      }),
    );
  }

  getRaw<T>(endpoint: string, query?: object | null): Observable<ApiResponse<T>> {
    return this.api.get<T>(endpoint, query ?? null, PLANNED);
  }

  post<T>(endpoint: string, body: object): Observable<ApiResponse<T>> {
    return this.api.post<T>(endpoint, body, PLANNED);
  }

  put<T>(endpoint: string, body: object): Observable<ApiResponse<T>> {
    return this.api.put<T>(endpoint, body, PLANNED);
  }

  delete<T>(endpoint: string, query?: object | null): Observable<ApiResponse<T>> {
    return this.api.delete<T>(endpoint, query ?? null, PLANNED);
  }

  /**
   * Saves keys of the merchant document (`base/create` with model `merchant`). `action` names
   * the change for the activity log (`Update`, or `Delete` after a row was removed).
   */
  saveMerchant(
    id: string,
    data: Record<string, unknown>,
    action?: MerchantSaveAction,
  ): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>(
      'base/create',
      { model: 'merchant', id, ...(action ? { action } : {}), data: { _id: id, ...data } },
      PLANNED,
    );
  }

  /** Reads some keys of the merchant document. */
  findMerchantFields(id: string, fields: readonly string[]): Observable<Record<string, unknown>> {
    return this.api
      .post<unknown>('base/find/data/byid', { id, model: 'merchant', fields }, PLANNED)
      .pipe(map((response) => asRecord(response.data)));
  }

  static byId(path: string, id: string): string {
    return `${path}/${encodeURIComponent(id)}`;
  }
}
