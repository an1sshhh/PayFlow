import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import {
  ApiKey,
  ApiKeyListQuery,
  ApiKeyWithSecret,
  ApiResponse,
  CreateApiKeyRequest,
  RotateApiKeyRequest,
  SelectOption,
} from '../shared/models';
import { ApiService } from '../shared/services';
import { toIsoEndOfDayExclusive } from '../shared/utils';

export type ApiKeyDisplayStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED';

/** Grace periods offered when rotating a key (`expireOldInHours`). */
export const ROTATION_GRACE_OPTIONS: SelectOption<number>[] = [
  { value: 0, label: 'Revoke the old key now' },
  { value: 1, label: 'Keep the old key for 1 hour' },
  { value: 24, label: 'Keep the old key for 24 hours' },
  { value: 72, label: 'Keep the old key for 3 days' },
  { value: 168, label: 'Keep the old key for 7 days' },
];

/** Merchant API keys (CONTRACT 13.4). The full secret is returned only by create and rotate. */
@Injectable({ providedIn: 'root' })
export class ApiKeysService {
  private readonly api = inject(ApiService);

  list(query: ApiKeyListQuery): Observable<ApiResponse<ApiKey[]>> {
    return this.api.get<ApiKey[]>('api-keys', query);
  }

  create(body: CreateApiKeyRequest): Observable<ApiResponse<ApiKeyWithSecret>> {
    return this.api.post<ApiKeyWithSecret>('api-keys', body, { skipErrorToast: true });
  }

  rotate(id: string, body: RotateApiKeyRequest): Observable<ApiResponse<ApiKeyWithSecret>> {
    return this.api.post<ApiKeyWithSecret>(`api-keys/${id}/rotate`, body, {
      skipErrorToast: true,
    });
  }

  revoke(id: string): Observable<ApiResponse<ApiKey>> {
    return this.api.delete<ApiKey>(`api-keys/${id}`);
  }

  /** Body of `POST /api-keys`; the expiry date (YYYY-MM-DD) means "valid through that day". */
  buildCreateRequest(name: string, expiresOn: string | null): CreateApiKeyRequest {
    const expiresAt = expiresOn ? toIsoEndOfDayExclusive(expiresOn) : undefined;
    return { name: name.trim(), ...(expiresAt ? { expiresAt } : {}) };
  }

  /** ACTIVE keys past `expiresAt` are refused by the API: show them as expired. */
  displayStatus(key: ApiKey, now: number = Date.now()): ApiKeyDisplayStatus {
    if (key.status === 'REVOKED') {
      return 'REVOKED';
    }
    if (key.expiresAt && new Date(key.expiresAt).getTime() <= now) {
      return 'EXPIRED';
    }
    return 'ACTIVE';
  }

  /** `pf_sk_DemoKe...0001` */
  maskedKey(key: ApiKey): string {
    return `${key.prefix}...${key.last4}`;
  }
}
