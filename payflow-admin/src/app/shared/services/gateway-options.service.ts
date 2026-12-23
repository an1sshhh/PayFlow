import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

import { GatewayOption } from '../models/gateway.model';
import { SelectOption } from '../models/common.model';
import { gatewayLabel } from '../utils/object.util';
import { ApiService, toData } from './api.service';

/**
 * Acquirer names for pickers and tables: `GET /core/gateways/options` (`{ code, name, enabled }`,
 * every role, ordered by priority). Feature services call this instead of wrapping the endpoint
 * themselves. Requests are quiet: a picker that cannot load stays empty.
 */
@Injectable({ providedIn: 'root' })
export class GatewayOptionsService {
  private readonly api = inject(ApiService);

  /** The raw list; errors reach the caller (quiet: no toast). */
  list(): Observable<GatewayOption[]> {
    return this.api
      .get<GatewayOption[]>('gateways/options', null, { skipErrorToast: true })
      .pipe(toData());
  }

  /** The list, or an empty one when it cannot be loaded. */
  listOrEmpty(): Observable<GatewayOption[]> {
    return this.list().pipe(catchError(() => of<GatewayOption[]>([])));
  }

  /** Picker options in API (priority) order; `inactiveSuffix` marks disabled acquirers. */
  selectOptions(
    options: readonly GatewayOption[],
    inactiveSuffix: string | null = '(suspended)',
  ): SelectOption[] {
    return options.map((option) => {
      const name = option.name || gatewayLabel(option.code);
      return {
        value: option.code,
        label: !option.enabled && inactiveSuffix ? `${name} ${inactiveSuffix}` : name,
      };
    });
  }

  /** `listOrEmpty()` mapped to picker options. */
  loadSelectOptions(inactiveSuffix: string | null = '(suspended)'): Observable<SelectOption[]> {
    return this.listOrEmpty().pipe(map((options) => this.selectOptions(options, inactiveSuffix)));
  }
}
