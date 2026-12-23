import { Injectable, inject } from '@angular/core';
import { Observable, map, switchMap, takeWhile, timer } from 'rxjs';

import { environment } from '../../environments/environment';
import { PfListItem } from '../shared/components';
import { ApiResponse, SelectOption } from '../shared/models/common.model';
import {
  ACTIVE_RECON_STATUSES,
  DISCREPANCY_SEVERITIES,
  DISCREPANCY_STATUSES,
  DISCREPANCY_TYPES,
  Discrepancy,
  DiscrepancyListQuery,
  DiscrepancySide,
  DiscrepancyStatus,
  DiscrepancyType,
  ReconReportStatus,
  ReconSyncResult,
  ReconSyncStatus,
  ReconciliationReport,
  ReconciliationReportListQuery,
  RunReconciliationRequest,
  SyncGatewayTransactionsRequest,
  SyncGatewayTransactionsResult,
  UpdateDiscrepancyRequest,
} from '../shared/models/reconciliation.model';
import { ApiRequestOptions, ApiService, GatewayOptionsService, toData } from '../shared/services';
import {
  PickerDate,
  compact,
  formatDateTime,
  formatMoney,
  gatewayLabel,
  humanize,
  rangeDays,
  toApiRange,
  validateDateRange,
  toCsv,
} from '../shared/utils';
import {
  RECON_UPLOAD_MAX_BYTES,
  RECON_UPLOAD_TARGET_LABELS,
  ReconUpload,
  ReconUploadFilters,
  ReconUploadForm,
  ReconUploadListRequest,
  ReconUploadTarget,
} from './reconciliation.models';

/** Longest period one run may cover (the API refuses more). */
export const RECON_MAX_PERIOD_DAYS = 31;

/** Discrepancies carry no currency; amounts are shown in the platform default. */
export const RECON_DISPLAY_CURRENCY = 'INR';

/** Rows per page of the run list (reference panel pages by 10). */
export const RECON_PAGE_SIZE = 10;

/** The run list refreshes on its own every 30 s, and every 5 s while a run is queued or running. */
export const RECON_REFRESH_MS = 30_000;
export const RECON_ACTIVE_REFRESH_MS = 5_000;

/** Value of the 'Recon Merchant/Acquirer' column: PayFlow reconciles per acquirer only. */
export const RECON_TYPE_LABEL = 'Acquirer';

/** TRUE / FALSE / '-' of a field in the 'Recon Status' column. */
export type ReconMatch = 'TRUE' | 'FALSE' | '-';

export interface ReconMatchFlags {
  amount: ReconMatch;
  fee: ReconMatch;
  status: ReconMatch;
}

export interface DiscrepancyTypeInfo {
  type: DiscrepancyType;
  label: string;
  /** Tab label on the report (the tab bar must fit one row at desktop widths); `label` if unset. */
  tabLabel?: string;
  description: string;
}

/** Display order and wording of the discrepancy types. */
export const DISCREPANCY_TYPE_INFO: readonly DiscrepancyTypeInfo[] = [
  {
    type: 'MISSING_GATEWAY',
    label: 'Missing in acquirer',
    description: 'PayFlow captured or refunded it; the acquirer has no record',
  },
  {
    type: 'MISSING_INTERNAL',
    label: 'Missing internally',
    description: 'The acquirer captured or refunded it; PayFlow has no record',
  },
  {
    type: 'AMOUNT_MISMATCH',
    label: 'Amount mismatch',
    tabLabel: 'Amount',
    description: 'Both sides know it but disagree on the amount',
  },
  {
    type: 'STATUS_MISMATCH',
    label: 'Status mismatch',
    tabLabel: 'Status',
    description: 'Both sides know it but disagree on the outcome',
  },
  {
    type: 'FEE_MISMATCH',
    label: 'Fee mismatch',
    tabLabel: 'Fee',
    description: 'The acquirer charged a different fee than PayFlow recorded',
  },
  {
    type: 'DUPLICATE_GATEWAY',
    label: 'Duplicate',
    description: 'The acquirer holds more than one live transaction for one payment',
  },
  {
    type: 'LEDGER_MISMATCH',
    label: 'Ledger mismatch',
    tabLabel: 'Ledger',
    description: 'The ledger entry is missing or has a different amount',
  },
];

/** One line of an acquirer sync outcome. */
export interface SyncResultLine {
  gatewayCode: string;
  name: string;
  status: ReconSyncStatus;
  text: string;
}

/** One row of the side-by-side comparison of a discrepancy. */
export interface DiscrepancyComparisonRow {
  id: 'amount' | 'status' | 'fee';
  label: string;
  internal: string;
  gateway: string;
  differs: boolean;
}

/** Reconciliation runs, reports and discrepancies (`/core/reconciliation`, CONTRACT 12.6, 13.13). */
@Injectable({ providedIn: 'root' })
export class ReconciliationService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);

  // ── File reconciliation (reference 'Upload File'; planned endpoints) ─────

  /** Planned: uploaded reconciliation files, newest first. */
  listUploads(body: ReconUploadListRequest): Observable<ApiResponse<ReconUpload[]>> {
    return this.api
      .post<unknown>('base/getrecon', body, { skipErrorToast: true })
      .pipe(map((response) => ({ ...response, data: listOf(response.data).map(toReconUpload) })));
  }

  /** Planned: uploads a CSV to reconcile against a merchant or an acquirer for a period. */
  upload(form: FormData): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>('base/recon', form, { skipErrorToast: true });
  }

  uploadListRequest(
    filters: ReconUploadFilters,
    page: number,
    limit: number,
  ): ReconUploadListRequest {
    const target = filters.targetId ? filters.target : null;
    return {
      page,
      pagesize: limit,
      sortby: 'createdAt',
      sortdirection: -1,
      filters: compact({
        from: filters.from || undefined,
        to: filters.to || undefined,
        recon_type: target ?? undefined,
        recon_id: target ? (filters.targetId ?? undefined) : undefined,
      }),
    };
  }

  /** Why the upload form cannot be sent, or null. */
  validateUpload(value: ReconUploadForm): string | null {
    const range = validateDateRange(value.from, value.to);
    if (range) {
      return range;
    }
    if (!value.target || !value.targetId) {
      return 'Please choose a merchant or an acquirer.';
    }
    if (!value.file) {
      return 'Please select a CSV file.';
    }
    return this.fileProblem(value.file);
  }

  /** Why a picked file cannot be uploaded (CSV only, at most 5 MB), or null. */
  fileProblem(file: File): string | null {
    const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
    const typeOk = ['text/csv', 'application/vnd.ms-excel', ''].includes(file.type);
    if (extension !== 'csv' || !typeOk) {
      return 'Please select a valid CSV file (.csv only).';
    }
    if (file.size > RECON_UPLOAD_MAX_BYTES) {
      return 'The file is larger than 5 MB.';
    }
    return null;
  }

  /** Multipart body of the upload (the reference's query fields travel as form fields). */
  uploadFormData(value: ReconUploadForm): FormData {
    const data = new FormData();
    if (value.file) {
      data.append('file', value.file, value.file.name);
    }
    data.append('from_date', value.from);
    data.append('to_date', value.to);
    if (value.target === 'MERCHANT' && value.targetId) {
      data.append('merchantId', value.targetId);
    }
    if (value.target === 'ACQUIRER' && value.targetId) {
      data.append('gatewayCode', value.targetId);
    }
    return data;
  }

  /** The sample file's columns (amounts in minor units). */
  sampleCsv(): string {
    return toCsv(
      [
        {
          transactionId: 'pay_xxxxxxxxxxxx',
          orderId: 'order-1001',
          amount: '150050',
          status: 'CAPTURED',
          currency: 'INR',
          createdAt: '2026-01-31T09:30:00.000Z',
        },
      ],
      [
        { key: 'transactionId', label: 'transaction_id' },
        { key: 'orderId', label: 'order_id' },
        { key: 'amount', label: 'amount' },
        { key: 'status', label: 'status' },
        { key: 'currency', label: 'currency' },
        { key: 'createdAt', label: 'created_at' },
      ],
    );
  }

  uploadTargetLabel(target: ReconUploadTarget | null): string {
    return target ? RECON_UPLOAD_TARGET_LABELS[target] : '-';
  }

  // ── API ──────────────────────────────────────────────────────────────────

  run(
    body: RunReconciliationRequest,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<ReconciliationReport>> {
    return this.api.post<ReconciliationReport>('reconciliation/run', body, options);
  }

  /**
   * Pulls the acquirers' own transactions of a period into the gateway side of reconciliation
   * (`POST /reconciliation/sync`). A run does this first by default; this lets an admin refresh
   * the gateway side on its own, e.g. before a run with "sync first" turned off.
   */
  syncTransactions(
    body: SyncGatewayTransactionsRequest,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<SyncGatewayTransactionsResult>> {
    return this.api.post<SyncGatewayTransactionsResult>('reconciliation/sync', body, options);
  }

  /**
   * Period of a run or sync from the 'From Date' / 'To Date' pickers: start of the From day to
   * the start of the day after To (capped at now), IST days. Null when a date is missing.
   */
  periodRequest(
    from: PickerDate,
    to: PickerDate,
    gatewayCodes: readonly string[] = [],
    now = new Date(),
  ): SyncGatewayTransactionsRequest | null {
    const range = toApiRange(from, to, now);
    if (!range) {
      return null;
    }
    return {
      ...(gatewayCodes.length ? { gatewayCodes: [...gatewayCodes] } : {}),
      periodStart: range.from,
      periodEnd: range.to,
    };
  }

  /** Message of an invalid run period (missing dates, From after To, more than 31 days), or null. */
  validatePeriod(from: PickerDate, to: PickerDate): string | null {
    const message = validateDateRange(from, to);
    if (message) {
      return message;
    }
    const days = rangeDays(from, to) ?? 0;
    return days > RECON_MAX_PERIOD_DAYS
      ? `A run covers at most ${RECON_MAX_PERIOD_DAYS} days.`
      : null;
  }

  /** "12 payments and 3 refunds read", "Skipped: not configured", "Failed: timeout". */
  syncLines(results: readonly ReconSyncResult[] | null | undefined): SyncResultLine[] {
    return (results ?? []).map((result) => {
      let text: string;
      if (result.status === 'SYNCED') {
        const payments = result.payments ?? 0;
        const refunds = result.refunds ?? 0;
        text = `${payments} payment${payments === 1 ? '' : 's'} and ${refunds} refund${refunds === 1 ? '' : 's'} read from the acquirer`;
      } else if (result.status === 'SKIPPED') {
        text = `Skipped: ${result.reason ?? 'not available'}`;
      } else {
        text = `Failed: ${result.reason ?? 'unknown error'}`;
      }
      return {
        gatewayCode: result.gatewayCode,
        name: gatewayLabel(result.gatewayCode),
        status: result.status,
        text,
      };
    });
  }

  /** Banner tone of a sync outcome: any failure = warning, all synced = success, else info. */
  syncTone(results: readonly ReconSyncResult[]): 'success' | 'warning' | 'info' {
    if (results.some((result) => result.status === 'FAILED')) {
      return 'warning';
    }
    return results.length > 0 && results.every((result) => result.status === 'SYNCED')
      ? 'success'
      : 'info';
  }

  listReports(
    query: ReconciliationReportListQuery,
  ): Observable<ApiResponse<ReconciliationReport[]>> {
    return this.api.get<ReconciliationReport[]>('reconciliation/reports', query);
  }

  getReport(reportId: string, options: ApiRequestOptions = {}): Observable<ReconciliationReport> {
    return this.api
      .get<ReconciliationReport>(`reconciliation/reports/${reportId}`, null, options)
      .pipe(toData());
  }

  /** Emits the report now and every poll interval until it is no longer queued / running. */
  watchReport(reportId: string): Observable<ReconciliationReport> {
    return timer(0, environment.pollIntervalMs).pipe(
      switchMap(() => this.getReport(reportId, { skipErrorToast: true })),
      takeWhile((report) => this.isActive(report.status), true),
    );
  }

  listDiscrepancies(
    reportId: string,
    query: DiscrepancyListQuery,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<Discrepancy[]>> {
    return this.api.get<Discrepancy[]>(
      `reconciliation/reports/${reportId}/discrepancies`,
      query,
      options,
    );
  }

  updateDiscrepancy(
    discrepancyId: string,
    body: UpdateDiscrepancyRequest,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<Discrepancy>> {
    return this.api.patch<Discrepancy>(
      `reconciliation/discrepancies/${discrepancyId}`,
      body,
      options,
    );
  }

  // ── Mapping ──────────────────────────────────────────────────────────────

  isActive(status: ReconReportStatus): boolean {
    return ACTIVE_RECON_STATUSES.includes(status);
  }

  typeLabel(type: DiscrepancyType): string {
    return DISCREPANCY_TYPE_INFO.find((info) => info.type === type)?.label ?? humanize(type);
  }

  typeInfo(type: DiscrepancyType): DiscrepancyTypeInfo {
    return (
      DISCREPANCY_TYPE_INFO.find((info) => info.type === type) ?? {
        type,
        label: humanize(type),
        description: '',
      }
    );
  }

  /** Acquirer picker (`GET /gateways/options`); an unreachable list leaves the picker empty. */
  acquirerOptions(): Observable<SelectOption[]> {
    return this.gatewayDirectory.listOrEmpty().pipe(
      map((options) =>
        [...options]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((option) => ({
            value: option.code,
            label: option.name || gatewayLabel(option.code),
          })),
      ),
    );
  }

  /** Reports whose run date (`createdAt`) falls in the picker range; all of them without dates. */
  filterByRunDate(
    reports: readonly ReconciliationReport[],
    from: PickerDate,
    to: PickerDate,
  ): ReconciliationReport[] {
    const range = toApiRange(from, to, new Date(8.64e15));
    if (!range) {
      return [...reports];
    }
    const start = new Date(range.from).getTime();
    const end = new Date(range.to).getTime();
    return reports.filter((report) => {
      const created = new Date(report.createdAt).getTime();
      return created >= start && created < end;
    });
  }

  /** Acquirer names of a report, from the loaded options ('All acquirers' when none was chosen). */
  acquirerNames(
    report: Pick<ReconciliationReport, 'gatewayCodes'>,
    options: readonly SelectOption[],
  ): string {
    return report.gatewayCodes.length
      ? report.gatewayCodes
          .map(
            (code) => options.find((option) => option.value === code)?.label ?? gatewayLabel(code),
          )
          .join(', ')
      : 'All acquirers';
  }

  /** 'Recon Status' of a discrepancy: TRUE when both sides agree, FALSE when they differ, '-' when a side is missing. */
  matchFlags(discrepancy: Discrepancy): ReconMatchFlags {
    const internal = discrepancy.internal ?? emptySide();
    const gateway = discrepancy.gateway ?? emptySide();
    return {
      amount: matchOf(internal.amount, gateway.amount),
      fee: matchOf(internal.fee, gateway.fee),
      status: matchOf(internal.status, gateway.status),
    };
  }

  reportStatusOptions(): SelectOption[] {
    return (['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED'] satisfies ReconReportStatus[]).map(
      (status) => ({
        value: status,
        label: humanize(status),
      }),
    );
  }

  discrepancyStatusOptions(): SelectOption[] {
    return DISCREPANCY_STATUSES.map((status) => ({ value: status, label: humanize(status) }));
  }

  severityOptions(): SelectOption[] {
    return [...DISCREPANCY_SEVERITIES]
      .reverse()
      .map((severity) => ({ value: severity, label: humanize(severity) }));
  }

  typeOptions(): SelectOption[] {
    return DISCREPANCY_TYPES.map((type) => ({ value: type, label: this.typeLabel(type) }));
  }

  gatewaysLabel(report: Pick<ReconciliationReport, 'gatewayCodes'>): string {
    return report.gatewayCodes.length
      ? report.gatewayCodes.map((code) => gatewayLabel(code)).join(', ')
      : 'All acquirers';
  }

  periodLabel(report: Pick<ReconciliationReport, 'periodStart' | 'periodEnd'>): string {
    return `${formatDateTime(report.periodStart)} to ${formatDateTime(report.periodEnd)}`;
  }

  /** "124 of 128" (matched of gateway transactions); `-` until the report completes. */
  matchedLabel(report: ReconciliationReport): string {
    const totals = report.summary?.totals;
    return totals ? `${totals.matched} of ${totals.gatewayTransactions}` : '-';
  }

  reportItems(report: ReconciliationReport): PfListItem[] {
    return [
      { label: 'Report ID', value: report.id, type: 'code', copyable: true },
      { label: 'Status', value: report.status, type: 'badge', badgeDomain: 'reconciliation' },
      { label: 'Acquirers', value: this.gatewaysLabel(report) },
      { label: 'Period', value: this.periodLabel(report), fullWidth: true },
      { label: 'Triggered by', value: report.triggeredBy, type: 'code' },
      { label: 'Queued', value: report.createdAt, type: 'date' },
      { label: 'Started', value: report.startedAt, type: 'date' },
      { label: 'Completed', value: report.completedAt, type: 'date' },
    ];
  }

  /** Internal vs gateway values of a discrepancy, field by field. */
  comparison(discrepancy: Discrepancy): DiscrepancyComparisonRow[] {
    const internal = discrepancy.internal ?? emptySide();
    const gateway = discrepancy.gateway ?? emptySide();
    return [
      {
        id: 'amount',
        label: 'Amount',
        internal: this.money(internal.amount),
        gateway: this.money(gateway.amount),
        differs: internal.amount !== gateway.amount,
      },
      {
        id: 'status',
        label: 'Status',
        internal: internal.status ? humanize(internal.status) : 'Not recorded',
        gateway: gateway.status ? humanize(gateway.status) : 'Not recorded',
        differs: (internal.status ?? null) !== (gateway.status ?? null),
      },
      {
        id: 'fee',
        label: 'Fee',
        internal: this.money(internal.fee),
        gateway: this.money(gateway.fee),
        differs: internal.fee !== gateway.fee,
      },
    ];
  }

  sideSummary(side: DiscrepancySide | null | undefined): string {
    if (!side || (side.amount === null && side.status === null)) {
      return 'Not recorded';
    }
    const status = side.status ? humanize(side.status) : 'no status';
    return `${this.money(side.amount)} - ${status}`;
  }

  /** Statuses an admin can move a discrepancy to from its current status. */
  nextStatuses(status: DiscrepancyStatus): DiscrepancyStatus[] {
    return status === 'OPEN'
      ? ['RESOLVED', 'IGNORED']
      : (['OPEN', 'RESOLVED', 'IGNORED'].filter((next) => next !== status) as DiscrepancyStatus[]);
  }

  private money(amount: number | null | undefined): string {
    return amount === null || amount === undefined
      ? 'Not recorded'
      : formatMoney(amount, RECON_DISPLAY_CURRENCY);
  }
}

function matchOf<T>(internal: T | null | undefined, gateway: T | null | undefined): ReconMatch {
  if (internal === null || internal === undefined || gateway === null || gateway === undefined) {
    return '-';
  }
  return internal === gateway ? 'TRUE' : 'FALSE';
}

function emptySide(): DiscrepancySide {
  return { amount: null, status: null, fee: null };
}

// ── Narrowing helpers for planned endpoints (free-form JSON) ────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function listOf(data: unknown): unknown[] {
  if (Array.isArray(data)) {
    return data;
  }
  const record = asRecord(data);
  const items = record?.['items'] ?? record?.['result'];
  return Array.isArray(items) ? items : [];
}

function toReconUpload(entry: unknown): ReconUpload {
  const record = asRecord(entry) ?? {};
  const type = text(record['recon_type']).toUpperCase();
  return {
    id: text(record['_id']) || text(record['id']),
    createdAt: text(record['createdAt']) || null,
    target: type === 'MERCHANT' || type === 'ACQUIRER' ? type : null,
    name: text(record['recon_name']) || '-',
    targetId: text(record['recon_id']) || text(record['mrt_id']) || text(record['acquirer_code']),
    fromDate: text(record['from_date']) || null,
    toDate: text(record['to_date']) || null,
    status: text(record['status']) || 'PENDING',
  };
}
