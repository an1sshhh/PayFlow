import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, HostListener, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { Subject, catchError, finalize, of, takeUntil, timeout } from 'rxjs';

import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsDatePickerComponent } from '../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

import { ApiService } from '../../shared/services/api.service';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { environment } from '../../../environments/environment';
import { loadTerminalOptions, terminalKeysOf } from '../recon-terminal-filter';
import { loadStatusOptions, statusKeysOf } from '../recon-status-filter';
import { DATE_PRESETS, DatePreset, istToday, presetRange, toApiDay, toDateOrNull, validateDateRange } from '../recon-date-filter';

export interface ReconCompareRow {
  id: string;
  // PayFlow Details
  payflow_txn_id: string;
  payflow_mrt_ref_id: string;
  payflow_terminal_id: string;
  payflow_terminal_name: string;
  payflow_acq_id: string;
  payflow_payment_type: string;
  payflow_old_amount: number;
  payflow_new_amount: number;
  payflow_points: number | null;
  payflow_status: string;
  // Internal Details
  recon_txn_id: string;
  recon_mrt_ref_id: string;
  recon_terminal_id: string;
  recon_terminal_name: string;
  recon_new_amount: number | null;
  recon_points: number | null;
  recon_status: string;
  // Recon Status
  recon_amount_match: boolean | null;
  recon_points_match: boolean | null;
  recon_status_match: boolean | null;
  // Meta
  createdAt: string;
}

interface ReconCompareFilters {
  transaction_id: string;
  merchant_order_token: string;
}

@Component({
  selector: 'app-recon-txn-compare',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsDatePickerComponent,
    VmsSelectComponent,
    VmsToastComponent,
    VmsPaginationComponent
  ],
  templateUrl: './recon-txn-compare.component.html',
  styleUrl: './recon-txn-compare.component.scss'
})
export class ReconTxnCompareComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  readonly API_URL = environment.apiUrl;

  isLoading = false;
  exportAccess = false;
  showDownloadMenu = false;

  tableData: ReconCompareRow[] = [];

  paginator = { page: 1, pageSize: 10, total: 0 };

  readonly presets = DATE_PRESETS;
  selectedPreset: DatePreset = 'today';
  from_date: Date | null = istToday();
  to_date: Date | null = istToday();
  maxDate: Date = istToday();

  terminalOptions: VmsSelectOption[] = [];
  selectedTerminals: VmsSelectOption[] = [];

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'error';

  filters: ReconCompareFilters = {
    transaction_id: '',
    merchant_order_token: ''
  };

  /** Filters as of the last Search / Reset. Paging and Download use these, so editing a
   * field or date never reaches the API until Search is clicked. */
  private applied = { from_date: toApiDay(istToday()), to_date: toApiDay(istToday()), terminal_keys: '', status: '', ...this.filters };

  /** Filters the PayFlow side: the status of the PayFlow order, not the recon record. */
  statusOptions: VmsSelectOption[] = [];
  selectedStatuses: VmsSelectOption[] = [];

  ngOnInit(): void {
    this.simpleAccessService
      .getData('Reports', 'Recon Transaction Compare')
      .pipe(takeUntil(this.destroy$))
      .subscribe((data) => {
        this.exportAccess = !!data?.access?.includes('Export');
      });

    loadTerminalOptions(this.apiService, this.API_URL)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (options) => { this.terminalOptions = options; this.cdr.detectChanges(); },
        error: () => { this.terminalOptions = []; },
      });

    loadStatusOptions(this.apiService, this.API_URL, toApiDay(istToday()))
      .pipe(takeUntil(this.destroy$))
      .subscribe((options) => { this.statusOptions = options; this.cdr.detectChanges(); });

    this.fetchCompare();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Fills the From/To dates for a preset ('custom' leaves them as they are). */
  setPreset(preset: DatePreset): void {
    this.selectedPreset = preset;
    const range = presetRange(preset);
    if (range) {
      this.from_date = range.from;
      this.to_date = range.to;
    }
  }

  onTerminalChange(selected: VmsSelectOption[] | null): void {
    this.selectedTerminals = selected || [];
  }

  /** A preset chip fills the dates and loads the data straight away; 'custom' just unlocks the pickers. */
  onPresetClick(preset: DatePreset): void {
    this.setPreset(preset);
    if (preset !== 'custom') {
      this.onSearch();
    }
  }

  onFromDateChange(date: Date | string | null): void {
    this.from_date = toDateOrNull(date);
    this.selectedPreset = 'custom';
  }

  onToDateChange(date: Date | string | null): void {
    this.to_date = toDateOrNull(date);
    this.selectedPreset = 'custom';
  }

  /** Enter inside a filter field must not run a search — it only runs from the Search button. */
  blockEnterInField(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  onStatusChange(selected: VmsSelectOption[] | null): void {
    this.selectedStatuses = selected || [];
  }

  onSearch(): void {
    const problem = validateDateRange(this.from_date, this.to_date);
    if (problem) {
      this.showErrorToast(problem);
      return;
    }
    this.commitFilters();
    this.paginator.page = 1;
    this.fetchCompare();
  }

  onReset(): void {
    this.filters = { transaction_id: '', merchant_order_token: '' };
    this.selectedStatuses = [];
    this.selectedTerminals = [];
    this.setPreset('today');
    this.maxDate = istToday();
    this.commitFilters();
    this.paginator.page = 1;
    this.fetchCompare();
  }

  /** Copies the current filter inputs into the snapshot used for requests. */
  private commitFilters(): void {
    const trimmed = Object.fromEntries(
      Object.entries(this.filters).map(([k, v]) => [k, v.trim()]),
    ) as unknown as ReconCompareFilters;
    this.filters = trimmed;
    this.applied = {
      from_date: toApiDay(this.from_date),
      to_date: toApiDay(this.to_date),
      terminal_keys: terminalKeysOf(this.selectedTerminals),
      status: statusKeysOf(this.selectedStatuses),
      ...trimmed,
    };
  }

  private showErrorToast(message: string): void {
    this.showToastMessage(message, 'error');
  }

  private showToastMessage(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false;
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchCompare();
  }

  @HostListener('document:click', ['$event.target'])
  onDocumentClick(target: EventTarget | null): void {
    if (!(target instanceof HTMLElement) || !target.closest('.download-dropdown')) {
      this.showDownloadMenu = false;
    }
  }

  toggleDownloadMenu(event: MouseEvent): void {
    event.stopPropagation();
    this.showDownloadMenu = !this.showDownloadMenu;
  }

  /** The applied filters as the query string the export endpoints read. */
  private exportQuery(): URLSearchParams {
    const query = new URLSearchParams();
    const f = this.applied;
    if (f.from_date) query.set('from_date', f.from_date);
    if (f.to_date) query.set('to_date', f.to_date);
    if (f.transaction_id) query.set('transaction_id', f.transaction_id);
    if (f.merchant_order_token) query.set('merchant_order_token', f.merchant_order_token);
    if (f.status) query.set('status', f.status);
    if (f.terminal_keys) query.set('terminal_keys', f.terminal_keys);
    return query;
  }

  onDownload(): void {
    window.open(`${this.API_URL}/base/recon-txn-compare/export?${this.exportQuery().toString()}`, '_blank');

    // The CSV download is served by the backend GET /export, whose activityAudit
    // entry would only capture the raw query string. Fire the same export beacon
    // as the PDF download so the audit log records the applied filters in a
    // structured form (format: 'csv'). The GET /export itself is excluded from
    // activityAudit (see NEVER_LOGGED_EXACT) so no duplicate entry is written.
    // Fire-and-forget: a failure must never surface to the user.
    this.logExport('csv');
  }

  /**
   * The PDF is built by the server (it streams and summarises the rows, so a range of hundreds of thousands
   * of transactions never reaches the browser). The spinner stays up until the file arrives and is saved.
   */
  onDownloadPdf(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    this.apiService
      .getBlob(`${this.API_URL}/reports/view/recon-txn-compare/download/pdf?${this.exportQuery().toString()}`, 90000)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.isLoading = false; this.cdr.detectChanges(); })
      )
      .subscribe({
        next: (response) => {
          if (!response.body) {
            this.showErrorToast('Could not generate the PDF. Try a smaller date range.');
            return;
          }
          this.saveBlob(response.body, `recon_txn_compare_${Date.now()}.pdf`);

          this.logExport('pdf');
        },
        error: (err) => { void this.reportPdfError(err); }
      });
  }

  private saveBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  /** The server answers errors as JSON, but the request asked for a blob, so the message has to be read out of it. */
  private async reportPdfError(err: unknown): Promise<void> {
    let message = 'Could not generate the PDF. Try a smaller date range.';
    if (err instanceof HttpErrorResponse && err.error instanceof Blob) {
      try {
        const body = JSON.parse(await err.error.text());
        message = body?.error?.message || body?.message || message;
      } catch {
        // not JSON: keep the generic message
      }
    }
    this.showErrorToast(message);
  }

  /** Audit beacon: the activity log records an export with its structured filters. Fire-and-forget. */
  private logExport(format: 'csv' | 'pdf'): void {
    this.apiService
      .post(`${this.API_URL}/base/recon-txn-compare/export-log`, { format, ...this.applied })
      .pipe(catchError(() => of(null)))
      .subscribe();
  }

  matchLabel(val: boolean | null): string {
    if (val === null) return '-';
    return val ? 'TRUE' : 'FALSE';
  }

  matchClass(val: boolean | null): string {
    if (val === null) return 'match-na';
    return val ? 'match-true' : 'match-false';
  }

  private fetchCompare(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    const body = {
      page: this.paginator.page,
      pagesize: this.paginator.pageSize,
      filters: { ...this.applied }
    };

    this.apiService.post(`${this.API_URL}/base/recon-txn-compare/list`, body)
      .pipe(
        timeout(30000),
        takeUntil(this.destroy$),
        finalize(() => { this.isLoading = false; this.cdr.detectChanges(); })
      )
      .subscribe({
        next: (response: any) => {
          const payload = response?.data?.items
            ? response.data
            : (response?.items ? response : (response?.data || {}));

          const items = payload?.items || [];
          this.paginator.total = payload?.total || response?.pagination?.totalItems || 0;

          this.tableData = items.map((item: any) => ({
            id: item.id || item._id,
            payflow_txn_id: item.payflow_txn_id || '-',
            payflow_mrt_ref_id: item.payflow_mrt_ref_id || '-',
            payflow_terminal_id: item.payflow_terminal_id || '-',
            payflow_terminal_name: item.payflow_terminal_name || '-',
            payflow_acq_id: item.payflow_acq_id || '-',
            payflow_payment_type: item.payflow_payment_type || '-',
            payflow_old_amount: item.payflow_old_amount ?? 0,
            payflow_new_amount: item.payflow_new_amount ?? 0,
            payflow_points: item.payflow_points,
            payflow_status: item.payflow_status || '-',
            recon_txn_id: item.recon_txn_id || '-',
            recon_mrt_ref_id: item.recon_mrt_ref_id || '-',
            recon_terminal_id: item.recon_terminal_id || '-',
            recon_terminal_name: item.recon_terminal_name || '-',
            recon_new_amount: item.recon_new_amount,
            recon_points: item.recon_points,
            recon_status: item.recon_status || '-',
            recon_amount_match: item.recon_amount_match,
            recon_points_match: item.recon_points_match,
            recon_status_match: item.recon_status_match,
            createdAt: item.createdAt
          }));

          this.cdr.detectChanges();
        },
        error: () => {
          this.tableData = [];
          this.paginator.total = 0;
          this.cdr.detectChanges();
        }
      });
  }
}
