import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { ApiResponse } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import { SmtpConfig, SmtpConfigRecord, SmtpFilterBody, SmtpFilterData } from './smtp-configuration.models';

/** Planned endpoints: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;

const LIST_ENDPOINT = 'base/filter';
const SAVE_ENDPOINT = 'base/smtp/config';

/** Rejects the characters the panel blocks in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

export const SMTP_MESSAGES = {
  saved: 'SMTP configuration saved',
  invalid: 'Please fill all required fields correctly.',
} as const;

export function emptySmtpConfig(): SmtpConfig {
  return { Server: '', PORT: null, User: '', Password: '', from_email: '', Bcc: '' };
}

function toPort(value: number | string | null | undefined): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const port = Number(value);
    return Number.isFinite(port) ? port : null;
  }
  return null;
}

export function toSmtpConfig(record: SmtpConfigRecord | undefined): SmtpConfig {
  if (!record) {
    return emptySmtpConfig();
  }
  return {
    Server: record.Server ?? '',
    PORT: toPort(record.PORT),
    User: record.User ?? '',
    Password: record.Password ?? '',
    from_email: record.from_email ?? '',
    Bcc: record.Bcc ?? '',
  };
}

/** Trimmed text fields; the password is sent as typed. */
export function buildSaveBody(value: SmtpConfig): SmtpConfig {
  return {
    Server: value.Server.trim(),
    PORT: value.PORT,
    User: value.User.trim(),
    Password: value.Password,
    from_email: value.from_email.trim(),
    Bcc: value.Bcc.trim(),
  };
}

function readFirst(response: ApiResponse<SmtpFilterData | SmtpConfigRecord[] | null>): SmtpConfigRecord | undefined {
  const data = response.data;
  if (Array.isArray(data)) {
    return data[0];
  }
  return Array.isArray(data?.items) ? data.items[0] : undefined;
}

@Injectable({ providedIn: 'root' })
export class SmtpConfigurationService {
  private readonly api = inject(ApiService);

  load(): Observable<SmtpConfig> {
    const body: SmtpFilterBody = { model: 'smtp_config', filters: {}, sortby: '_id', page: 1, fields: [] };
    return this.api
      .post<SmtpFilterData | SmtpConfigRecord[] | null>(LIST_ENDPOINT, body, QUIET)
      .pipe(map((response) => toSmtpConfig(readFirst(response))));
  }

  save(config: SmtpConfig): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>(SAVE_ENDPOINT, buildSaveBody(config), QUIET);
  }
}
