import { Injectable, inject } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Observable, map } from 'rxjs';

import { PfTableColumn } from '../shared/components';
import {
  ApiValidationIssue,
  CreateStatusCodeRequest,
  Pagination,
  SelectOption,
  StatusCode,
  StatusCodeListQuery,
} from '../shared/models';
import { ApiService, toData } from '../shared/services/api.service';
import {
  StatusCodeFilters,
  StatusCodeForm,
  StatusCodeFormValue,
  StatusCodeMode,
  StatusCodeRow,
} from './status-codes.models';

const ENDPOINT = 'status-codes';

/** Save errors are shown in the open form (issues on the fields, conflicts under the code). */
const QUIET = { skipErrorToast: true } as const;

export const STATUS_CODE_PAGE_SIZE = 10;

/** API conflicts that are about the code the user typed. */
export const STATUS_CODE_CONFLICTS: readonly string[] = [
  'STATUS_CODE_ALREADY_EXISTS',
  'STATUS_CODE_IN_USE',
];

export const STATUS_CODE_COLUMNS: PfTableColumn<StatusCodeRow>[] = [
  { key: 'code', label: 'Code', mono: true },
  { key: 'description', label: 'Description' },
  {
    key: 'status',
    label: 'Status',
    type: 'badge',
    badgeMapping: { Active: 'success', Suspended: 'warning' },
  },
];

export const STATUS_OPTIONS: SelectOption<'true' | 'false'>[] = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Suspended' },
];

export const STATUS_CODE_TITLES: Record<StatusCodeMode, string> = {
  create: 'Add status code',
  view: 'View status code',
  edit: 'Edit status code',
};

/** Rejects the characters the API refuses in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

/** The code as typed: 1-20 letters, digits, _ . - (the API trims and upper-cases it). */
export const CODE_INPUT_PATTERN = /^\s*[A-Za-z0-9_.-]{1,20}\s*$/;
export const CODE_INPUT_MESSAGE = 'Use 1-20 characters: letters, digits, _ . -';

/** API field lengths. */
export const STATUS_CODE_MAX_LENGTHS = {
  code: 20,
  description: 200,
  abbreviation: 50,
  message: 300,
} as const;

/** Status Codes master (CONTRACT 13.19): list, read, create, update. Staff only. */
@Injectable({ providedIn: 'root' })
export class StatusCodesService {
  private readonly api = inject(ApiService);

  // ── List ────────────────────────────────────────────────────────────────

  list(
    filters: StatusCodeFilters,
    page: number,
    limit: number,
  ): Observable<{ rows: StatusCodeRow[]; pagination: Pagination | null }> {
    return this.api.get<StatusCode[]>(ENDPOINT, this.listQuery(filters, page, limit)).pipe(
      map((response) => ({
        rows: (response.data ?? []).map((item) => this.toRow(item)),
        pagination: response.pagination ?? null,
      })),
    );
  }

  /** Code and description are literal "contains" filters on the API; newest first. */
  listQuery(filters: StatusCodeFilters, page: number, limit: number): StatusCodeListQuery {
    // The API refuses longer filters (400); no stored value is longer, so cutting loses nothing.
    const code = filters.code.trim().slice(0, STATUS_CODE_MAX_LENGTHS.code);
    const description = filters.description.trim().slice(0, STATUS_CODE_MAX_LENGTHS.description);
    return {
      page,
      limit,
      ...(code ? { code } : {}),
      ...(description ? { description } : {}),
      ...(filters.status ? { active: filters.status === 'true' } : {}),
      sort: '-createdAt',
    };
  }

  toRow(item: StatusCode): StatusCodeRow {
    return {
      id: item.id,
      code: item.code,
      description: item.description,
      status: item.active ? 'Active' : 'Suspended',
    };
  }

  // ── Record ──────────────────────────────────────────────────────────────

  byId(id: string): Observable<StatusCode> {
    return this.api.get<StatusCode>(`${ENDPOINT}/${encodeURIComponent(id)}`).pipe(toData());
  }

  /** POST without an id, PATCH (every field) with one. Quiet: the form shows the error. */
  save(body: CreateStatusCodeRequest, id: string | null): Observable<StatusCode> {
    const request = id
      ? this.api.patch<StatusCode>(`${ENDPOINT}/${encodeURIComponent(id)}`, body, QUIET)
      : this.api.post<StatusCode>(ENDPOINT, body, QUIET);
    return request.pipe(toData());
  }

  // ── Form ────────────────────────────────────────────────────────────────

  form(): StatusCodeForm {
    const text = (max: number): FormControl<string> =>
      new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.maxLength(max),
          Validators.pattern(NO_BRACES_PATTERN),
          notBlank,
        ],
      });
    return new FormGroup({
      code: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(CODE_INPUT_PATTERN)],
      }),
      description: text(STATUS_CODE_MAX_LENGTHS.description),
      abbreviation: text(STATUS_CODE_MAX_LENGTHS.abbreviation),
      message: text(STATUS_CODE_MAX_LENGTHS.message),
      active: new FormControl<'true' | 'false' | null>(null, { validators: [Validators.required] }),
    });
  }

  formValue(record: StatusCode): StatusCodeFormValue {
    return {
      code: record.code,
      description: record.description,
      abbreviation: record.abbreviation,
      message: record.message,
      active: record.active ? 'true' : 'false',
    };
  }

  /** Body of POST / PATCH: trimmed, code upper case. */
  toBody(form: StatusCodeForm): CreateStatusCodeRequest {
    const value = form.getRawValue();
    return {
      code: value.code.trim().toUpperCase(),
      description: value.description.trim(),
      abbreviation: value.abbreviation.trim(),
      message: value.message.trim(),
      active: value.active === 'true',
    };
  }

  /**
   * Where a save error goes: validation issues onto their fields, a duplicate or in-use code
   * under the code field, with the API message for the toast.
   */
  saveErrorIssues(error: unknown): { issues: ApiValidationIssue[]; message: string } {
    const apiError = ApiService.toApiError(error);
    if (STATUS_CODE_CONFLICTS.includes(apiError.code)) {
      return { issues: [{ path: 'code', message: apiError.message }], message: apiError.message };
    }
    return { issues: apiError.issues, message: apiError.message };
  }
}

/** Only spaces count as empty (the API trims before its length check). */
function notBlank(control: AbstractControl): ValidationErrors | null {
  const value: unknown = control.value;
  return typeof value === 'string' && value !== '' && !value.trim() ? { required: true } : null;
}
