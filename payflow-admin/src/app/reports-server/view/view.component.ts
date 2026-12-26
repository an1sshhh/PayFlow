import { Component, OnInit, HostListener, viewChild } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';

// VMS Components
import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsDatePickerComponent } from '../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';

type ReportSelectOption = VmsSelectOption & {
  mid?: string;
  code?: string;
};

@Component({
  selector: 'app-reports-server-view',
  standalone: true,
  imports: [FormsModule, RouterModule, VmsSelectComponent, VmsDatePickerComponent, VmsInputComponent],
  templateUrl: './view.component.html',
  styleUrls: ['./view.component.scss']
})
export class ReportsServerViewComponent implements OnInit {
  API_URL = environment.apiUrl;

  readonly fromDatePicker = viewChild<VmsDatePickerComponent>('fromDatePicker');
  readonly toDatePicker = viewChild<VmsDatePickerComponent>('toDatePicker');

  reportTypes: VmsSelectOption[] = [];

  currencyOptions: VmsSelectOption[] = [
    { id: '', itemName: 'All Currencies' },
    { id: 'AED', itemName: 'AED' },
    { id: 'INR', itemName: 'INR' },
    { id: 'USD', itemName: 'USD' },
    { id: 'BHD', itemName: 'BHD' },
    { id: 'KWD', itemName: 'KWD' },
    { id: 'OMR', itemName: 'OMR' },
    { id: 'QAR', itemName: 'QAR' },
    { id: 'SAR', itemName: 'SAR' }
  ];

  statusOptions: VmsSelectOption[] = [
    { id: '', itemName: 'All Status' },
    { id: 'CREATED', itemName: 'Created' },
    { id: 'CAPTURED', itemName: 'Captured' },
    { id: 'PENDING', itemName: 'Pending' },
    { id: 'FAIL', itemName: 'Failed' },
    { id: 'DROPED', itemName: 'Dropped' },
    { id: 'REFUNDED', itemName: 'Refunded' },
    { id: 'PARTIAL_REFUNDED', itemName: 'Partial Refunded' },
    { id: 'ISSETTLED', itemName: 'Settled' }
  ];

  merchantOptions: ReportSelectOption[] = [{ id: '', itemName: 'All Merchants', mid: '' }];
  acquirerOptions: ReportSelectOption[] = [{ id: '', itemName: 'All Acquirers', code: '' }];

  selectedReportType: VmsSelectOption = this.reportTypes[0];
  selectedCurrency: VmsSelectOption = this.currencyOptions[0];
  selectedStatus: VmsSelectOption = this.statusOptions[0];
  selectedMerchant: ReportSelectOption = this.merchantOptions[0];
  selectedAcquirer: ReportSelectOption = this.acquirerOptions[0];

  // Recon-specific filters (used when Recon Transaction Report is selected)
  reconTransactionId: string = '';
  reconMid: string = '';
  reconTerminalId: string = '';
  reconMerchantToken: string = '';

  // SFTP Scheduler Logs filters
  sftpJobName: string = '';
  sftpStatus: string = '';

  fromDate: string = '';
  toDate: string = '';
  maxDate: Date = new Date();

  isLoading: boolean = false;

  // Report types that use async CSV queue (Generate + Download History pattern)
  // vs inline fetch (Fetch Report pattern)
  private readonly asyncReportTypes = new Set(['transactions', 'order-transaction']);

  // Report types that use Search + paginated table + Download CSV (not async, not funnel-style)
  private readonly searchReportTypes = new Set(['recon-transaction', 'recon-txn-audit-logs', 'sftp-scheduler-logs']);

  // Report types that render a complete page of their own (filters, table, export), so the
  // shell shows only the report-type selector for them and none of its shared filter fields.
  private readonly selfContainedReportTypes = new Set(['payment-transactions']);

  // Report types that only need date + report-specific text filters (hide currency/merchant/acquirer/status)
  private readonly reconReportTypes = new Set(['recon-transaction', 'recon-txn-audit-logs', 'enbd-eod', 'sftp-scheduler-logs', 'recon-txn-compare']);

  // Date-filtered search report with its own CSV + PDF downloads (starts on today, like the scheduler)
  private readonly compareReportTypes = new Set(['recon-txn-compare']);

  // Report types that show the recon-specific text filter inputs (transaction_id, mid, terminal_id, merchant_token)
  private readonly reconTextFilterTypes = new Set(['recon-transaction', 'recon-txn-audit-logs']);

  /** True when the currently selected report uses the async generate-and-download flow */
  get isAsyncReport(): boolean {
    return this.asyncReportTypes.has(this.selectedReportType?.id as string);
  }

  /** True when the selected report brings its own filters, so the shell's shared filters are hidden */
  get isSelfContainedReport(): boolean {
    return this.selfContainedReportTypes.has(this.selectedReportType?.id as string);
  }

  /** True when the currently selected report uses Search + Download table pattern */
  get isSearchReport(): boolean {
    return this.searchReportTypes.has(this.selectedReportType?.id as string);
  }

  /** True when the ENBD Recon Transaction Compare report is selected */
  get isCompareReport(): boolean {
    return this.compareReportTypes.has(this.selectedReportType?.id as string);
  }

  /** True when the generic filter row (currency, merchant, acquirer, status) should be hidden */
  get hideGenericFilters(): boolean {
    return this.reconReportTypes.has(this.selectedReportType?.id as string);
  }

  /** True when the recon-specific text filter row should be shown */
  get showReconFilters(): boolean {
    return this.reconTextFilterTypes.has(this.selectedReportType?.id as string);
  }

  /** True when SFTP Scheduler Logs filter row should be shown */
  get showSftpFilters(): boolean {
    return this.selectedReportType?.id === 'sftp-scheduler-logs';
  }

  get primaryBtnLabel(): string {
    if (this.isAsyncReport)  return 'Generate Report';
    if (this.isSearchReport || this.isCompareReport) return 'Search';
    return this.isLoading ? 'Fetching...' : 'Fetch Report';
  }

  onPrimaryAction(): void {
    // All three modes dispatch the same applyReportFilters event with the current filters.
    // fetchReport() handles the event dispatch for inline and search reports.
    // dispatchFilters() handles it for async (generate) reports.
    if (this.isAsyncReport) {
      this.dispatchFilters();
    } else {
      this.fetchReport(); // covers both inline-fetch and search-table patterns
    }
  }

  private dispatchFilters(): void {
    const filters = {
      from_date:   this.formatDateForAPI(this.fromDate),
      to_date:     this.formatDateForAPI(this.toDate),
      curr_code:     this.selectedCurrency.id,
      merchant_id:   this.selectedMerchant.id,
      merchant_mid:  this.selectedMerchant.mid || '',
      acquirer_id:   this.selectedAcquirer.id,
      acquirer_code: this.selectedAcquirer.code || '',
      acquirer_name: this.selectedAcquirer.id ? (this.selectedAcquirer.itemName || '') : '',
      status:        this.selectedStatus.id,
      reportType:  this.selectedReportType?.id || ''
    };
    // Attach recon-specific filters when applicable
    if (this.selectedReportType?.id === 'recon-transaction' || this.selectedReportType?.id === 'recon-txn-audit-logs') {
      Object.assign(filters, {
        transaction_id: this.reconTransactionId,
        mid: this.reconMid,
        terminal_id: this.reconTerminalId,
        merchant_token: this.reconMerchantToken
      });
    }
    localStorage.setItem('reportFilters', JSON.stringify(filters));
    window.dispatchEvent(new CustomEvent('generateAsyncReport', { detail: filters }));
  }

  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private apiService: ApiService
  ) {}

  ngOnInit(): void {
    // Set default dates (today)
    const today = new Date();
    this.fromDate = this.formatDate(today);
    this.toDate = this.formatDate(today);

    // Load dropdowns — loadReportTypes handles navigation after configs load
    this.loadMerchants();
    this.loadAcquirers();
    this.loadReportTypes();
  }

  private formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    // Return in DD/MM/YYYY format for display in date picker
    return `${day}/${month}/${year}`;
  }

  private formatDateForAPI(date: string): string {
    // Convert DD/MM/YYYY to YYYY-MM-DD for API calls
    if (!date) return '';
    const parts = date.split('/');
    if (parts.length === 3) {
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return date;
  }

  private loadMerchants(): void {
    this.apiService.post(`${this.API_URL}/base/list`, { model: 'merchant', fields: ['_id', 'name', 'mid'] })
      .subscribe({
        next: (res: any) => {
          const merchants = res?.data?.items || res?.data || [];
          this.merchantOptions = [
            { id: '', itemName: 'All Merchants', mid: '' },
            ...merchants.map((m: any) => ({ id: m._id, itemName: m.name || m.mid || m._id, mid: m.mid || '' }))
          ];
        },
        error: () => { /* silently ignore */ }
      });
  }

  private loadAcquirers(): void {
    this.apiService.post(`${this.API_URL}/base/list`, { model: 'acquirer', fields: ['_id', 'name', 'code'] })
      .subscribe({
        next: (res: any) => {
          const acquirers = res?.data?.items || res?.data || [];
          this.acquirerOptions = [
            { id: '', itemName: 'All Acquirers', code: '' },
            ...acquirers.map((a: any) => ({ id: a._id, itemName: a.name || a.code || a._id, code: a.code || '' }))
          ];
        },
        error: () => { /* silently ignore */ }
      });
  }

  private loadReportTypes(): void {
    // Reliable static list matching registered routes.
    // Add new entries here as reports are migrated to reports-server.
    this.reportTypes = [
      { id: 'funnel',               itemName: 'Funnel Report' },
      { id: 'summary',              itemName: 'Summary Report' },
      { id: 'transactions',         itemName: 'Transactions Report' },
      { id: 'payment-transactions',  itemName: 'Payment Transaction Report' },
      { id: 'recon-transaction',    itemName: 'Recon Transaction Report' },
      { id: 'order-transaction',    itemName: 'Order Transaction Report' },
      { id: 'enbd-eod',             itemName: 'ENBD EOD Report' },
      { id: 'recon-txn-compare',    itemName: 'ENBD Recon Transaction Compare Report' },
      { id: 'sftp-scheduler-logs',  itemName: 'SFTP Scheduler Logs' }
    ];

    const currentChild = this.route.firstChild;
    const savedId      = localStorage.getItem('selectedReportType');
    const target       = this.reportTypes.find(r => r.id === savedId) || this.reportTypes[0];

    if (target) { this.selectedReportType = target; }

    if (!currentChild) {
      setTimeout(() => this.navigateToReport(target?.id as string || 'funnel'), 0);
    } else {
      const activeId = currentChild.snapshot?.routeConfig?.path;
      if (activeId) {
        const found = this.reportTypes.find(r => r.id === activeId);
        if (found) this.selectedReportType = found;
      }
    }
  }

  onReportTypeChange(value: VmsSelectOption | string): void {
    const reportId = typeof value === 'string' ? value : value?.id as string;
    this.selectedReportType = this.reportTypes.find(r => r.id === reportId) || this.reportTypes[0];
    localStorage.setItem('selectedReportType', reportId);

    // For search-type reports (recon), clear dates so all records load without date restriction
    if (this.searchReportTypes.has(reportId)) {
      this.fromDate = '';
      this.toDate   = '';
      this.reconTransactionId = '';
      this.reconMid           = '';
      this.reconTerminalId    = '';
      this.reconMerchantToken = '';
      this.sftpJobName        = '';
      this.sftpStatus         = '';
    } else {
      // Restore today's date for other report types (including enbd-eod)
      const today = new Date();
      this.fromDate = this.formatDate(today);
      this.toDate   = this.formatDate(today);
    }

    this.navigateToReport(reportId);
  }

  onCurrencyChange(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.selectedCurrency = this.currencyOptions.find(c => c.id === id) || this.currencyOptions[0];
  }

  onStatusChange(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.selectedStatus = this.statusOptions.find(s => s.id === id) || this.statusOptions[0];
  }

  onMerchantChange(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.selectedMerchant = this.merchantOptions.find(m => m.id === id) || this.merchantOptions[0];
  }

  onAcquirerChange(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.selectedAcquirer = this.acquirerOptions.find(a => a.id === id) || this.acquirerOptions[0];
  }

  onFromDateChange(date: any): void {
    if (date) {
      // Receive Date object from date picker, store as formatted string
      // The date picker will handle the display formatting
      this.fromDate = date instanceof Date ? this.formatDate(date) : date;
    } else {
      this.fromDate = '';
    }
  }

  onToDateChange(date: any): void {
    if (date) {
      // Receive Date object from date picker, store as formatted string
      // The date picker will handle the display formatting
      this.toDate = date instanceof Date ? this.formatDate(date) : date;
    } else {
      this.toDate = '';
    }
  }

  fetchReport(): void {
    const filters: any = {
      reportType: this.selectedReportType?.id || ''
    };

    // Only include date filters if set (recon reports start with empty dates = no date restriction)
    if (this.fromDate) filters.from_date = this.formatDateForAPI(this.fromDate);
    if (this.toDate)   filters.to_date   = this.formatDateForAPI(this.toDate);

    // Include generic filters only for non-recon reports
    if (!this.isSearchReport && !this.isCompareReport) {
      filters.curr_code      = this.selectedCurrency.id;
      filters.merchant_id    = this.selectedMerchant.id;
      filters.merchant_mid   = this.selectedMerchant.mid || '';
      filters.acquirer_id    = this.selectedAcquirer.id;
      filters.acquirer_code  = this.selectedAcquirer.code || '';
      filters.acquirer_name  = this.selectedAcquirer.id ? (this.selectedAcquirer.itemName || '') : '';
      filters.status         = this.selectedStatus.id;
    }

    // Attach recon-specific filters
    if (this.isSearchReport) {
      filters.transaction_id = this.reconTransactionId;
      filters.mid            = this.reconMid;
      filters.terminal_id    = this.reconTerminalId;
      filters.merchant_token = this.reconMerchantToken;
    }

    // Attach SFTP-specific filters
    if (this.showSftpFilters) {
      filters.sftp_job_name = this.sftpJobName;
      filters.sftp_status   = this.sftpStatus;
    }

    localStorage.setItem('reportFilters', JSON.stringify(filters));
    window.dispatchEvent(new CustomEvent('applyReportFilters', { detail: filters }));
  }

  resetFilters(): void {
    if (this.isSearchReport) {
      // Recon-style: clear all inputs, dates stay empty so all records load
      this.fromDate           = '';
      this.toDate             = '';
      this.reconTransactionId = '';
      this.reconMid           = '';
      this.reconTerminalId    = '';
      this.reconMerchantToken = '';
      this.sftpJobName        = '';
      this.sftpStatus         = '';
    } else {
      const today = new Date();
      this.fromDate = this.formatDate(today);
      this.toDate   = this.formatDate(today);
      this.selectedCurrency = this.currencyOptions[0];
      this.selectedStatus   = this.statusOptions[0];
      this.selectedMerchant = this.merchantOptions[0];
      this.selectedAcquirer = this.acquirerOptions[0];
    }

    localStorage.removeItem('reportFilters');

    // For search-type reports: refetch all records after reset
    if (this.isSearchReport) {
      window.dispatchEvent(new CustomEvent('applyReportFilters', {
        detail: { reportType: this.selectedReportType?.id || '' }
      }));
    } else {
      window.dispatchEvent(new CustomEvent('resetReportFilters', {
        detail: { reportType: this.selectedReportType?.id || '' }
      }));
    }
  }

  /**
   * Trigger CSV download using the currently applied search filters.
   * Dispatches a 'downloadSearchCSV' event so the active child component
   * can perform the download with its last search filter state.
   */
  downloadSearchCSV(): void {
    const filters = this.buildCurrentFilters();
    window.dispatchEvent(new CustomEvent('downloadSearchCSV', { detail: filters }));
  }

  /** Dispatches 'downloadSearchPDF' so the active child builds the PDF with its applied filters. */
  downloadSearchPDF(): void {
    window.dispatchEvent(new CustomEvent('downloadSearchPDF', { detail: this.buildCurrentFilters() }));
  }

  private buildCurrentFilters(): any {
    const filters: any = { reportType: this.selectedReportType?.id || '' };
    if (this.fromDate) filters.from_date = this.formatDateForAPI(this.fromDate);
    if (this.toDate)   filters.to_date   = this.formatDateForAPI(this.toDate);
    if (this.showReconFilters) {
      filters.transaction_id = this.reconTransactionId;
      filters.mid            = this.reconMid;
      filters.terminal_id    = this.reconTerminalId;
      filters.merchant_token = this.reconMerchantToken;
    }
    return filters;
  }

  private navigateToReport(reportType: string): void {
    this.router.navigate([reportType], { relativeTo: this.route });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const clickedInsideDatePicker = !!target.closest('vms-date-picker');
    if (!clickedInsideDatePicker) {
      this.closeDatePickers();
    }
  }

  private closeDatePickers(): void {
    const fromDatePicker = this.fromDatePicker();
    if (fromDatePicker) fromDatePicker.dropdownVisible = false;
    const toDatePicker = this.toDatePicker();
    if (toDatePicker) toDatePicker.dropdownVisible = false;
  }
}
