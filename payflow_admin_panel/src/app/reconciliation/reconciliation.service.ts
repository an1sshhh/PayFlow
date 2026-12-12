import { Injectable, inject } from '@angular/core';
import { Observable, switchMap, takeWhile, timer } from 'rxjs';

import { environment } from '../../environments/environment';
import { PfListItem } from '../shared/components';
import { ApiResponse, GATEWAY_CODES, SelectOption } from '../shared/models/common.model';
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
import { ApiRequestOptions, ApiService, toData } from '../shared/services/api.service';
import { formatDateTime, formatMoney, gatewayLabel, humanize } from '../shared/utils';

/** Longest period one run may cover (the API refuses more). */
export const RECON_MAX_PERIOD_DAYS = 31;

/** Discrepancies carry no currency; amounts are shown in the platform default. */
export const RECON_DISPLAY_CURRENCY = 'INR';

export interface DiscrepancyTypeInfo {
  type: DiscrepancyType;
  label: string;
  description: string;
}

/** Display order and wording of the discrepancy types. */
export const DISCREPANCY_TYPE_INFO: readonly DiscrepancyTypeInfo[] = [
  {
    type: 'MISSING_GATEWAY',
    label: 'Missing in gateway',
    description: 'PayFlow captured or refunded it; the gateway has no record',
  },
  {
    type: 'MISSING_INTERNAL',
    label: 'Missing internally',
    description: 'The gateway captured or refunded it; PayFlow has no record',
  },
  {
    type: 'AMOUNT_MISMATCH',
    label: 'Amount mismatch',
    description: 'Both sides know it but disagree on the amount',
  },
  {
    type: 'STATUS_MISMATCH',
    label: 'Status mismatch',
    description: 'Both sides know it but disagree on the outcome',
  },
  {
    type: 'FEE_MISMATCH',
    label: 'Fee mismatch',
    description: 'The gateway charged a different fee than PayFlow recorded',
  },
  {
    type: 'DUPLICATE_GATEWAY',
    label: 'Duplicate',
    description: 'The gateway holds more than one live transaction for one payment',
  },
  {
    type: 'LEDGER_MISMATCH',
    label: 'Ledger mismatch',
    description: 'The ledger entry is missing or has a different amount',
  },
];

/** Period choices of the acquirer sync (hours back from now). */
export const SYNC_PERIOD_OPTIONS: SelectOption<number>[] = [
  { value: 24, label: 'Last 24 hours' },
  { value: 24 * 7, label: 'Last 7 days' },
  { value: 24 * 30, label: 'Last 30 days' },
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

  /** Body of a sync covering the last `hours` hours, ending now. */
  buildSyncRequest(
    hours: number,
    gatewayCodes: string[] = [],
    now = new Date(),
  ): SyncGatewayTransactionsRequest {
    const span = Math.min(Math.max(1, Math.round(hours)), RECON_MAX_PERIOD_DAYS * 24);
    const body: SyncGatewayTransactionsRequest = {
      periodStart: new Date(now.getTime() - span * 60 * 60 * 1000).toISOString(),
      periodEnd: now.toISOString(),
    };
    if (gatewayCodes.length) {
      body.gatewayCodes = [...gatewayCodes];
    }
    return body;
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
  ): Observable<ApiResponse<Discrepancy[]>> {
    return this.api.get<Discrepancy[]>(`reconciliation/reports/${reportId}/discrepancies`, query);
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

  gatewayOptions(): SelectOption[] {
    return GATEWAY_CODES.map((code) => ({ value: code, label: gatewayLabel(code) }));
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
      : 'All gateways';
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
      { label: 'Report id', value: report.id, type: 'code', copyable: true },
      { label: 'Status', value: report.status, type: 'badge', badgeDomain: 'reconciliation' },
      { label: 'Gateways', value: this.gatewaysLabel(report) },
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

function emptySide(): DiscrepancySide {
  return { amount: null, status: null, fee: null };
}
