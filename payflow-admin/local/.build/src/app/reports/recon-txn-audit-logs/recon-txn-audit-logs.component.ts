import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, finalize, takeUntil, timeout } from 'rxjs';

import { VmsTableComponent, TableColumn } from '../../shared/components/data-components/vms-table/vms-table.component';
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
import { DATE_PRESETS, DatePreset, istToday, presetRange, toApiDay, toDateOrNull, validateDateRange } from '../recon-date-filter';

interface ReconTxnAuditLogsFilters {
  transaction_id: string;
  merchant_order_token: string;
  mid: string;
  terminal_id: string;
  push_status: string;
}

@Component({
  selector: 'app-recon-txn-audit-logs',
  standalone: true,
  imports: [
    FormsModule,
    VmsTableComponent,
    VmsButtonComponent,
    VmsInputComponent,
    VmsDatePickerComponent,
    VmsSelectComponent,
    VmsToastComponent,
    VmsPaginationComponent
],
  templateUrl: './recon-txn-audit-logs.component.html',
  styleUrl: './recon-txn-audit-logs.component.scss'
})
export class ReconTxnAuditLogsComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  readonly API_URL = environment.apiUrl;

  isLoading = false;
  exportAccess = false;

  items: any[] = [];
  tableData: any[] = [];

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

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

  filters: ReconTxnAuditLogsFilters = {
    transaction_id: '',
    merchant_order_token: '',
    mid: '',
    terminal_id: '',
    push_status: ''
  };

  /** Filters as of the last Search / Reset. Paging and Download use these, so editing a
   * field or date never reaches the API until Search is clicked. */
  private applied = { from_date: toApiDay(istToday()), to_date: toApiDay(istToday()), terminal_keys: '', ...this.filters };

  pushStatusOptions: VmsSelectOption[] = [
    { id: 'SUCCESS', itemName: 'Success' },
    { id: 'UPDATED', itemName: 'Updated' },
    { id: 'FAILED', itemName: 'Failed' }
  ];

  selectedPushStatus: VmsSelectOption | null = null;

  tableColumns: TableColumn[] = [
    { key: 'transaction_id', label: 'Transaction ID' },
    { key: 'merchant_order_token', label: 'Merchant Order Token' },
    { key: 'mid', label: 'Merchant ID (MID)' },
    { key: 'terminal_id', label: 'Terminal ID' },
    { key: 'terminal_name', label: 'Terminal Name' },
    { key: 'amount', label: 'Amount', type: 'number' },
    { key: 'currency', label: 'Currency' },
    { key: 'redeem_point', label: 'Redeem Points', type: 'number' },
    { key: 'redeem_amount', label: 'Redeem Amount', type: 'number' },
    { key: 'status_code', label: 'Status Code' },
    { key: 'status', label: 'Status' },
    { key: 'txn_datetime', label: 'Transaction DateTime', type: 'date', filterFormat: 'dd/MM/yyyy HH:mm:ss' },
    { key: 'push_status', label: 'Push Status' },
    { key: 'message', label: 'Message' },
    { key: 'createdAt', label: 'Created Date', type: 'date', filterFormat: 'dd/MM/yyyy HH:mm:ss' }
  ];

  ngOnInit(): void {
    this.simpleAccessService
      .getData('Reports', 'Recon Transaction Audit Logs')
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

    this.fetchReconTxnLogs();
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

  onPushStatusChange(option: VmsSelectOption | null): void {
    this.selectedPushStatus = option;
    this.filters.push_status = option?.id ?? '';
  }

  onSearch(): void {
    const problem = validateDateRange(this.from_date, this.to_date);
    if (problem) {
      this.showErrorToast(problem);
      return;
    }
    this.commitFilters();
    this.paginator.page = 1;
    this.fetchReconTxnLogs();
  }

  onReset(): void {
    this.filters = {
      transaction_id: '',
      merchant_order_token: '',
      mid: '',
      terminal_id: '',
      push_status: ''
    };
    this.selectedPushStatus = null;
    this.selectedTerminals = [];
    this.setPreset('today');
    this.maxDate = istToday();
    this.commitFilters();
    this.paginator.page = 1;
    this.fetchReconTxnLogs();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchReconTxnLogs();
  }

  onDownload(): void {
    const query = new URLSearchParams();
    const f = this.applied;

    if (f.from_date) query.set('from_date', f.from_date);
    if (f.to_date) query.set('to_date', f.to_date);
    if (f.transaction_id) query.set('transaction_id', f.transaction_id);
    if (f.merchant_order_token) query.set('merchant_order_token', f.merchant_order_token);
    if (f.mid) query.set('mid', f.mid);
    if (f.terminal_id) query.set('terminal_id', f.terminal_id);
    if (f.push_status) query.set('push_status', f.push_status);
    if (f.terminal_keys) query.set('terminal_keys', f.terminal_keys);

    const url = `${this.API_URL}/base/recon-txn-logs/export?${query.toString()}`;
    window.open(url, '_blank');
  }

  /** Copies the current filter inputs into the snapshot used for requests. */
  private commitFilters(): void {
    const trimmed = Object.fromEntries(
      Object.entries(this.filters).map(([k, v]) => [k, v.trim()]),
    ) as unknown as ReconTxnAuditLogsFilters;
    this.filters = trimmed;
    this.applied = {
      from_date: toApiDay(this.from_date),
      to_date: toApiDay(this.to_date),
      terminal_keys: terminalKeysOf(this.selectedTerminals),
      ...trimmed,
    };
  }

  private showErrorToast(message: string): void {
    this.showToast = false;
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private fetchReconTxnLogs(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    const requestBody = {
      page: this.paginator.page,
      pagesize: this.paginator.pageSize,
      filters: { ...this.applied }
    };

    this.apiService.post(`${this.API_URL}/base/recon-txn-logs/list`, requestBody)
      .pipe(
        timeout(30000),
        takeUntil(this.destroy$),
        finalize(() => {
          this.isLoading = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (response: any) => {
          const payload = response?.data?.items
            ? response.data
            : (response?.items ? response : (response?.data || {}));

          this.items = payload?.items || [];
          this.paginator.total = payload?.total || response?.pagination?.totalItems || 0;

          this.tableData = this.items.map((item: any) => ({
            id: item._id,
            transaction_id: item.transaction_id || '-',
            merchant_order_token: item.merchant_order_token || '-',
            mid: item.mid || '-',
            terminal_id: item.terminal_id || '-',
            terminal_name: item.terminal_name || '-',
            amount: item.amount != null ? item.amount / 100 : 0,
            currency: item.currency || '-',
            redeem_point: item.redeem_point ?? 0,
            redeem_amount: item.redeem_amount != null ? item.redeem_amount / 100 : 0,
            status_code: item.status_code || '-',
            status: item.status || '-',
            txn_datetime: item.txn_datetime,
            push_status: item.push_status || '-',
            message: item.message || '-',
            createdAt: item.createdAt
          }));

          this.cdr.detectChanges();
        },
        error: () => {
          this.items = [];
          this.tableData = [];
          this.paginator.total = 0;
          this.cdr.detectChanges();
        }
      });
  }
}
