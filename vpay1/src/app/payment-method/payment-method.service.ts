import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of, switchMap } from 'rxjs';

import { PfTableColumn } from '../shared/components';
import {
  BinRange,
  BinRangeListQuery,
  BinRangeOverlapDetails,
  BinUploadResult,
  CreateBinRangeBody,
  CreatePaymentMethodBody,
  PaymentMethodCardType,
  PaymentMethodKind,
  PaymentMethodListQuery,
  PaymentMethodMaster,
  PaymentMethodOption,
  SelectOption,
  UpdateBinRangeBody,
  UpdatePaymentMethodBody,
} from '../shared/models';
import { ApiError, ApiService, toData } from '../shared/services/api.service';
import { apiErrorMessage, downloadFile, toCsv } from '../shared/utils';
import { COUNTRY_OPTIONS } from './payment-method.countries';
import {
  BinFilters,
  BinRow,
  BinUploadIssue,
  ConflictMessage,
  EditEntity,
  EditFieldConfig,
  EditFormValue,
  EditSaveRequest,
  EditSaveResult,
  ListResult,
  MethodFilters,
  MethodRow,
  StatusLabel,
} from './payment-method.models';

const BASE = 'payment-methods';
const BINS = `${BASE}/bins`;

/** The tabs and the edit form render their own errors. */
const QUIET = { skipErrorToast: true } as const;
/** The API's longest `search` (longer -> 400): masters 100, BIN ranges 40 characters. */
export const METHOD_SEARCH_MAX = 100;
export const BIN_SEARCH_MAX = 40;

export const METHOD_PAGE_SIZE = 10;

/** Default sorts (API values). */
export const DEFAULT_METHOD_SORT = 'name';
export const DEFAULT_BIN_SORT = '-createdAt';
const METHOD_SORTS: ReadonlyArray<NonNullable<PaymentMethodListQuery['sort']>> = [
  'code',
  '-code',
  'name',
  '-name',
  '-createdAt',
];
const BIN_SORTS: ReadonlyArray<NonNullable<BinRangeListQuery['sort']>> = [
  'binFrom',
  '-binFrom',
  'createdAt',
  '-createdAt',
];

export const STATUS_BADGES: Partial<Record<StatusLabel, 'success' | 'neutral'>> = {
  Active: 'success',
  Inactive: 'neutral',
};

/** Status filter options: `inactiveLabel` is "Suspended" on the card / UPI / wallet tabs. */
export function statusFilterOptions(inactiveLabel: string): SelectOption<string>[] {
  return [
    { value: 'true', label: 'Active' },
    { value: 'false', label: inactiveLabel },
  ];
}

/** Code / Name / Logo / Status columns of the card, UPI, wallet and bank tables. */
export function methodColumns(
  codeLabel: string,
  nameLabel: string,
  withPopular = false,
): PfTableColumn<MethodRow>[] {
  const columns: PfTableColumn<MethodRow>[] = [
    { key: 'code', label: codeLabel, sortable: true, mono: true },
    { key: 'name', label: nameLabel, sortable: true },
    { key: 'logo', label: 'Logo', width: '120px', hideOn: 'mobile' },
  ];
  if (withPopular) {
    columns.push({ key: 'popularLabel', label: 'Popular', hideOn: 'mobile' });
  }
  columns.push(
    { key: 'statusLabel', label: 'Status', type: 'badge', badgeMapping: STATUS_BADGES },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  );
  return columns;
}

export const BIN_COLUMNS: PfTableColumn<BinRow>[] = [
  { key: 'countryName', label: 'Country' },
  { key: 'binFrom', label: 'BIN from', sortable: true, mono: true },
  { key: 'binTo', label: 'BIN to', mono: true },
  { key: 'bankName', label: 'Bank', subKey: 'bankCode', subMono: true, hideOn: 'mobile' },
  { key: 'cardType', label: 'Card type', mono: true, hideOn: 'mobile' },
  { key: 'statusLabel', label: 'Status', type: 'badge', badgeMapping: STATUS_BADGES },
  { key: 'actions', label: '', type: 'action', align: 'right' },
];

// ── BIN mapping CSV ────────────────────────────────────────────────────────

/** Upload header of the API (case-insensitive, any order). */
export const BIN_CSV_HEADERS = ['country', 'bank', 'type', 'bin_from', 'bin_to'];
export const BIN_CSV_SAMPLE_NAME = 'bin_mapping_sample.csv';
export const BIN_CSV_HEADER_MESSAGE =
  'Invalid file format. The first line must hold the columns: country,bank,type,bin_from,bin_to';
/** API limits of the upload. */
export const BIN_CSV_MAX_BYTES = 1024 * 1024;
export const BIN_CSV_MAX_ROWS = 5000;
/** Issues listed under a rejected upload (the rest are counted). */
export const BIN_UPLOAD_ISSUES_SHOWN = 50;

interface BinSampleRow {
  country: string;
  bank: string;
  type: string;
  bin_from: string;
  bin_to: string;
}

const BIN_SAMPLE_ROWS: BinSampleRow[] = [
  { country: 'IN', bank: 'BANK001', type: 'DEBIT01', bin_from: '424670', bin_to: '424686' },
  { country: 'India', bank: 'BANK002', type: 'CREDIT01', bin_from: '52430000', bin_to: '52439999' },
  { country: 'AE', bank: 'BANK003', type: 'DEBIT02', bin_from: '424361', bin_to: '424379' },
];

const CONFLICT_CODES = [
  'PAYMENT_METHOD_ALREADY_EXISTS',
  'PAYMENT_METHOD_IN_USE',
  'BIN_RANGE_OVERLAP',
];

@Injectable({ providedIn: 'root' })
export class PaymentMethodService {
  private readonly api = inject(ApiService);

  // ── Cards, UPI providers, wallets, banks ────────────────────────────────

  list(
    kind: PaymentMethodKind,
    filters: MethodFilters,
    page: number,
    limit: number,
    sort: string,
    cardType: PaymentMethodCardType | null = null,
  ): Observable<ListResult<MethodRow>> {
    const query = this.listQuery(filters, page, limit, sort, kind === 'cards' ? cardType : null);
    return this.api.get<PaymentMethodMaster[]>(`${BASE}/${kind}`, query, QUIET).pipe(
      map((response) => ({
        rows: (response.data ?? []).map((record) => this.toMethodRow(record)),
        pagination: response.pagination ?? null,
      })),
    );
  }

  listQuery(
    filters: MethodFilters,
    page: number,
    limit: number,
    sort: string,
    cardType: PaymentMethodCardType | null,
  ): PaymentMethodListQuery {
    const query: PaymentMethodListQuery = {
      page,
      limit,
      sort: pickSort(sort, METHOD_SORTS, 'name'),
    };
    const search = filters.search.trim().slice(0, METHOD_SEARCH_MAX).trim();
    if (search) {
      query.search = search;
    }
    const active = statusFilter(filters.status);
    if (active !== null) {
      query.active = active;
    }
    if (cardType) {
      query.cardType = cardType;
    }
    return query;
  }

  toMethodRow(record: PaymentMethodMaster): MethodRow {
    return {
      id: record.id,
      code: record.code,
      name: record.name,
      hasLogo: record.hasLogo === true,
      updatedAt: record.updatedAt ?? '',
      active: record.active === true,
      statusLabel: record.active ? 'Active' : 'Inactive',
      popular: record.popular === true,
      popularLabel: record.popular ? 'Yes' : 'No',
      cardType: record.cardType ?? null,
    };
  }

  /** The row opened in the edit form; `logoUrl` is the list's object URL (empty when none). */
  toEditEntity(row: MethodRow, logoUrl: string): EditEntity {
    const value: EditFormValue = { code: row.code, name: row.name, active: row.active };
    value['popular'] = row.popular;
    return { id: row.id, value, logoUrl, hasLogo: row.hasLogo };
  }

  /** Active entries of a kind (pickers, BIN bank names). */
  options(kind: PaymentMethodKind): Observable<PaymentMethodOption[]> {
    return this.api
      .get<PaymentMethodOption[]>(`${BASE}/${kind}/options`, null, QUIET)
      .pipe(map((response) => response.data ?? []));
  }

  setActive(kind: PaymentMethodKind, id: string, active: boolean): Observable<PaymentMethodMaster> {
    const body: UpdatePaymentMethodBody = { active };
    return this.api
      .patch<PaymentMethodMaster>(`${BASE}/${kind}/${encodeURIComponent(id)}`, body, QUIET)
      .pipe(toData());
  }

  // ── Logos ───────────────────────────────────────────────────────────────

  /** Logo bytes (bearer auth through ApiService); 404 when there is none. */
  logo(kind: PaymentMethodKind, id: string): Observable<Blob> {
    return this.api.getBlob(this.logoPath(kind, id), null, QUIET);
  }

  uploadLogo(kind: PaymentMethodKind, id: string, file: File): Observable<PaymentMethodMaster> {
    const formData = new FormData();
    formData.append('logo', file);
    return this.api
      .put<PaymentMethodMaster>(this.logoPath(kind, id), formData, QUIET)
      .pipe(toData());
  }

  removeLogo(kind: PaymentMethodKind, id: string): Observable<PaymentMethodMaster> {
    return this.api
      .delete<PaymentMethodMaster>(this.logoPath(kind, id), null, QUIET)
      .pipe(toData());
  }

  /** Null when the file may be sent, the message otherwise (the API sniffs the bytes again). */
  checkLogo(file: File, types: readonly string[], maxBytes: number): string | null {
    if (!types.includes(file.type)) {
      return 'Please select a PNG, JPEG or WebP image';
    }
    if (file.size > maxBytes) {
      return `The logo must be at most ${Math.round(maxBytes / 1024)} KB`;
    }
    return null;
  }

  // ── Save (generic edit form) ────────────────────────────────────────────

  /**
   * Masters: POST (create) or PATCH with the changed fields, then PUT / DELETE the logo. A logo
   * step that fails after the record was saved is reported in `logoError`, not as a failure.
   * BIN ranges: POST or PATCH with the changed fields.
   */
  save(request: EditSaveRequest): Observable<EditSaveResult> {
    const kind = request.config.entityType;
    if (kind === 'bins') {
      return this.saveBin(request);
    }
    const id = request.id;
    const logoChange = !!request.logo || request.removeLogo;
    let record$: Observable<string>;
    if (id) {
      const body = this.masterPatchBody(request);
      if (!Object.keys(body).length && !logoChange) {
        return of({ id, unchanged: true, logoError: null });
      }
      record$ = Object.keys(body).length
        ? this.api
            .patch<PaymentMethodMaster>(`${BASE}/${kind}/${encodeURIComponent(id)}`, body, QUIET)
            .pipe(map((response) => response.data.id))
        : of(id);
    } else {
      record$ = this.api
        .post<PaymentMethodMaster>(`${BASE}/${kind}`, this.masterCreateBody(request), QUIET)
        .pipe(map((response) => response.data.id));
    }
    return record$.pipe(
      switchMap((savedId) => {
        const done: EditSaveResult = { id: savedId, unchanged: false, logoError: null };
        const step$ = request.logo
          ? this.uploadLogo(kind, savedId, request.logo)
          : request.removeLogo
            ? this.removeLogo(kind, savedId)
            : null;
        if (!step$) {
          return of(done);
        }
        return step$.pipe(
          map(() => done),
          catchError((error: unknown) => of({ ...done, logoError: apiErrorMessage(error) })),
        );
      }),
    );
  }

  masterCreateBody(request: EditSaveRequest): CreatePaymentMethodBody {
    const { value, config } = request;
    const body: CreatePaymentMethodBody = {
      code: normaliseCode(value['code']),
      name: text(value['name']),
      active: value['active'] !== false,
    };
    if (config.entityType === 'cards') {
      body.cardType = request.cardType ?? 'DEBIT';
    }
    if (config.entityType === 'banks') {
      body.popular = value['popular'] === true;
    }
    return body;
  }

  /** Changed fields only; a code that differs only in case or spaces is unchanged. */
  masterPatchBody(request: EditSaveRequest): UpdatePaymentMethodBody {
    const { value, config } = request;
    const initial = request.initial ?? {};
    const body: UpdatePaymentMethodBody = {};
    const code = normaliseCode(value['code']);
    if (code !== normaliseCode(initial['code'])) {
      body.code = code;
    }
    const name = text(value['name']);
    if (name !== text(initial['name'])) {
      body.name = name;
    }
    if ((value['active'] !== false) !== (initial['active'] !== false)) {
      body.active = value['active'] !== false;
    }
    if (
      config.entityType === 'banks' &&
      (value['popular'] === true) !== (initial['popular'] === true)
    ) {
      body.popular = value['popular'] === true;
    }
    return body;
  }

  /** Empty form value with the field defaults (status Active, switches off). */
  emptyValue(fields: readonly EditFieldConfig[]): EditFormValue {
    const value: EditFormValue = {};
    for (const field of fields) {
      if (field.type === 'image') {
        continue;
      }
      if (field.key === 'active') {
        value[field.key] = true;
      } else if (field.type === 'switch') {
        value[field.key] = field.defaultValue === true;
      } else {
        value[field.key] = typeof field.defaultValue === 'string' ? field.defaultValue : '';
      }
    }
    return value;
  }

  /**
   * A 409 the edit form shows on a field: duplicate or in-use code on `code`, an overlapping BIN
   * range on `binFrom`. Null for any other error.
   */
  conflictMessage(error: unknown): ConflictMessage | null {
    if (
      !(error instanceof ApiError) ||
      error.status !== 409 ||
      !CONFLICT_CODES.includes(error.code)
    ) {
      return null;
    }
    if (error.code === 'BIN_RANGE_OVERLAP') {
      const details = readOverlap(error.details);
      const range = details ? ` ${details.binFrom} - ${details.binTo}` : '';
      return { field: 'binFrom', message: `Overlaps the active BIN range${range}` };
    }
    if (error.code === 'PAYMENT_METHOD_IN_USE') {
      return {
        field: 'code',
        message:
          error.message ||
          'This code is used by acquirer services or merchant payment methods and cannot be renamed',
      };
    }
    return { field: 'code', message: error.message || 'This code already exists' };
  }

  // ── BIN mappings ────────────────────────────────────────────────────────

  listBins(
    filters: BinFilters,
    page: number,
    limit: number,
    sort: string,
  ): Observable<ListResult<BinRange>> {
    return this.api
      .get<BinRange[]>(BINS, this.binQuery(filters, page, limit, sort), QUIET)
      .pipe(
        map((response) => ({ rows: response.data ?? [], pagination: response.pagination ?? null })),
      );
  }

  binQuery(filters: BinFilters, page: number, limit: number, sort: string): BinRangeListQuery {
    const query: BinRangeListQuery = { page, limit, sort: pickSort(sort, BIN_SORTS, '-createdAt') };
    const search = filters.search.trim().slice(0, BIN_SEARCH_MAX).trim();
    if (search) {
      query.search = search;
    }
    if (filters.country) {
      query.country = filters.country;
    }
    const active = statusFilter(filters.status);
    if (active !== null) {
      query.active = active;
    }
    return query;
  }

  /** `bankNames`: bank master code -> name (the BIN bank code is free text). */
  toBinRow(record: BinRange, bankNames: ReadonlyMap<string, string>): BinRow {
    const country = record.country ?? '';
    const bankCode = record.bankCode ?? '';
    return {
      id: record.id,
      country,
      countryName: COUNTRY_OPTIONS.find((option) => option.value === country)?.label ?? country,
      binFrom: record.binFrom ?? '',
      binTo: record.binTo ?? '',
      bankCode,
      bankName: bankNames.get(bankCode.toUpperCase()) ?? bankCode,
      cardType: record.cardType ?? '',
      active: record.active === true,
      statusLabel: record.active ? 'Active' : 'Inactive',
    };
  }

  bankNameMap(options: readonly PaymentMethodOption[]): Map<string, string> {
    return new Map(options.map((option) => [option.code.toUpperCase(), option.name]));
  }

  toBinEntity(row: BinRow): EditEntity {
    return {
      id: row.id,
      value: {
        country: row.country,
        binFrom: row.binFrom,
        binTo: row.binTo,
        bankCode: row.bankCode,
        cardType: row.cardType,
        active: row.active,
      },
      logoUrl: '',
      hasLogo: false,
    };
  }

  binCreateBody(value: EditFormValue): CreateBinRangeBody {
    return {
      country: text(value['country']).toUpperCase(),
      bankCode: text(value['bankCode']),
      cardType: text(value['cardType']),
      binFrom: text(value['binFrom']),
      binTo: text(value['binTo']),
      active: value['active'] !== false,
    };
  }

  binPatchBody(value: EditFormValue, initial: EditFormValue): UpdateBinRangeBody {
    const next = this.binCreateBody(value);
    const before = this.binCreateBody(initial);
    const body: UpdateBinRangeBody = {};
    for (const key of Object.keys(next) as (keyof CreateBinRangeBody)[]) {
      if (next[key] !== before[key]) {
        Object.assign(body, { [key]: next[key] });
      }
    }
    return body;
  }

  setBinActive(id: string, active: boolean): Observable<BinRange> {
    const body: UpdateBinRangeBody = { active };
    return this.api
      .patch<BinRange>(`${BINS}/${encodeURIComponent(id)}`, body, QUIET)
      .pipe(toData());
  }

  deleteBin(id: string): Observable<BinRange> {
    return this.api
      .delete<BinRange>(`${BINS}/${encodeURIComponent(id)}`, null, QUIET)
      .pipe(toData());
  }

  downloadBinSample(): void {
    const csv = toCsv(
      BIN_SAMPLE_ROWS,
      BIN_CSV_HEADERS.map((key) => ({ key, label: key })),
    );
    downloadFile(BIN_CSV_SAMPLE_NAME, csv);
  }

  /**
   * Null when the file may be sent, the message otherwise: a .csv of at most 1 MB whose first
   * line holds exactly the five upload columns (any order, any case). Rows are checked by the API.
   */
  async checkBinCsv(file: File): Promise<string | null> {
    if (!file.name.toLowerCase().endsWith('.csv')) {
      return 'Please select a CSV file';
    }
    if (file.size > BIN_CSV_MAX_BYTES) {
      return 'The file must be at most 1 MB';
    }
    let content: string;
    try {
      content = await file.text();
    } catch {
      return 'Could not read the file. Try again.';
    }
    const firstLine = content.replace(/^﻿/, '').split(/\r\n|\n/)[0] ?? '';
    const headers = firstLine
      .split(',')
      .map((cell) => cell.trim().replace(/^"|"$/g, '').trim().toLowerCase());
    const matches =
      headers.length === BIN_CSV_HEADERS.length &&
      BIN_CSV_HEADERS.every((header) => headers.includes(header));
    return matches ? null : BIN_CSV_HEADER_MESSAGE;
  }

  /** All or nothing: 201 `{ created, total }`, or 400 with one issue per problem row. */
  uploadBins(file: File): Observable<BinUploadResult> {
    const formData = new FormData();
    formData.append('file', file);
    return this.api.post<BinUploadResult>(`${BINS}/upload`, formData, QUIET).pipe(toData());
  }

  /** Issues of a rejected upload as table rows (`rows.<n>.<column>`, `rows.<n>`, `file`). */
  binUploadIssues(error: unknown): BinUploadIssue[] {
    if (!(error instanceof ApiError)) {
      return [];
    }
    return error.issues.map((issue, index) => {
      const id = String(index);
      const match = /^rows\.(\d+)(?:\.(\w+))?$/.exec(issue.path);
      if (match) {
        return { id, where: `Row ${match[1]}`, column: match[2] ?? '', message: issue.message };
      }
      return {
        id,
        where: 'File',
        column: issue.path === 'file' ? '' : issue.path,
        message: issue.message,
      };
    });
  }

  private saveBin(request: EditSaveRequest): Observable<EditSaveResult> {
    const id = request.id;
    if (id) {
      const body = this.binPatchBody(request.value, request.initial ?? {});
      if (!Object.keys(body).length) {
        return of({ id, unchanged: true, logoError: null });
      }
      return this.api
        .patch<BinRange>(`${BINS}/${encodeURIComponent(id)}`, body, QUIET)
        .pipe(map((response) => ({ id: response.data.id, unchanged: false, logoError: null })));
    }
    return this.api
      .post<BinRange>(BINS, this.binCreateBody(request.value), QUIET)
      .pipe(map((response) => ({ id: response.data.id, unchanged: false, logoError: null })));
  }

  private logoPath(kind: PaymentMethodKind, id: string): string {
    return `${BASE}/${kind}/${encodeURIComponent(id)}/logo`;
  }
}

/** 'true' / 'false' filter value -> boolean, null = all. */
function statusFilter(value: string | null): boolean | null {
  return value === 'true' ? true : value === 'false' ? false : null;
}

function pickSort<T extends string>(sort: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(sort) ? (sort as T) : fallback;
}

function text(value: string | boolean | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The API trims and upper-cases codes. */
function normaliseCode(value: string | boolean | undefined): string {
  return text(value).toUpperCase();
}

function readOverlap(details: unknown): BinRangeOverlapDetails | null {
  if (!details || typeof details !== 'object') {
    return null;
  }
  const candidate = details as Partial<Record<keyof BinRangeOverlapDetails, unknown>>;
  return typeof candidate.binFrom === 'string' && typeof candidate.binTo === 'string'
    ? {
        conflictingId: typeof candidate.conflictingId === 'string' ? candidate.conflictingId : '',
        binFrom: candidate.binFrom,
        binTo: candidate.binTo,
      }
    : null;
}
