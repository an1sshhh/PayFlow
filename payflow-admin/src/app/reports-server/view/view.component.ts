import { Component, ElementRef, OnDestroy, OnInit, afterNextRender, computed, effect, signal, viewChild } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';

import { FilterList, FilterValue, PfFilterFieldComponent, PfFilterPillComponent, injectPhone } from '../../ui/data';
import { PfDatePickerComponent, PfSelectComponent, PfSelectOption } from '../../ui/forms';
import { PfButtonComponent } from '../../ui/layout';

// Services
import { ApiService } from '../../shared/services/api.service';
import { REPORT_TABS } from '../services/report-tabs';
import { defaultReportView } from '../services/report-template-columns';
import { environment } from '../../../environments/environment';

type ReportSelectOption = PfSelectOption & {
  mid?: string;
  code?: string;
};

const ALL_COLUMNS_KEY = 'reportAllColumns';
/** What a table takes beside its columns: the outline and the row's action. */
const TABLE_EXTRA = 2 + 56;

type SharedFilter = 'currency' | 'merchant' | 'acquirer' | 'status';

@Component({
  selector: 'app-reports-server-view',
  standalone: true,
  imports: [FormsModule, RouterModule, PfButtonComponent, PfDatePickerComponent, PfFilterFieldComponent, PfFilterPillComponent, PfSelectComponent],
  templateUrl: './view.component.html',
  styleUrls: ['./view.component.scss']
})
export class ReportsServerViewComponent implements OnInit, OnDestroy {
  API_URL = environment.apiUrl;

  reportTypes: PfSelectOption[] = [];

  /** The filters every report shares, as pills. */
  readonly pills: { key: SharedFilter; label: string }[] = [
    { key: 'currency', label: 'Currency' },
    { key: 'merchant', label: 'Merchant' },
    { key: 'acquirer', label: 'Acquirer' },
    { key: 'status', label: 'Status' },
  ];
  /** The pill that is open, with the choices it offers. */
  openPill = '';
  pillField: FilterList | null = null;

  currencyOptions: PfSelectOption[] = [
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

  statusOptions: PfSelectOption[] = [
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

  selectedReportType: PfSelectOption = this.reportTypes[0];
  selectedCurrency: PfSelectOption = this.currencyOptions[0];
  selectedStatus: PfSelectOption = this.statusOptions[0];
  selectedMerchant: ReportSelectOption = this.merchantOptions[0];
  selectedAcquirer: ReportSelectOption = this.acquirerOptions[0];

  fromDate: string = '';
  toDate: string = '';
  maxDate: Date = new Date();

  isLoading: boolean = false;

  // Report types that use async CSV queue (Generate + Download History pattern)
  // vs inline fetch (Fetch Report pattern)
  private readonly asyncReportTypes = new Set(['transactions', 'order-transaction']);

  // Report types that render a complete page of their own (filters, table, export), so the
  // shell shows only the report-type selector for them and none of its shared filter fields.
  private readonly selfContainedReportTypes = new Set(['payment-transactions']);

  /** True when the currently selected report uses the async generate-and-download flow */
  get isAsyncReport(): boolean {
    return this.asyncReportTypes.has(this.selectedReportType?.id as string);
  }

  /** True when the selected report brings its own filters, so the shell's shared filters are hidden */
  get isSelfContainedReport(): boolean {
    return this.selfContainedReportTypes.has(this.selectedReportType?.id as string);
  }

  get primaryBtnLabel(): string {
    if (this.isAsyncReport)  return 'Generate report';
    return this.isLoading ? 'Fetching…' : 'Fetch report';
  }

  onPrimaryAction(): void {
    // Both modes dispatch the same applyReportFilters event with the current filters.
    // fetchReport() handles the event dispatch for inline reports.
    // dispatchFilters() handles it for async (generate) reports.
    if (this.isAsyncReport) {
      this.dispatchFilters();
    } else {
      this.fetchReport();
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
    localStorage.setItem('reportFilters', JSON.stringify(filters));
    window.dispatchEvent(new CustomEvent('generateAsyncReport', { detail: filters }));
  }

  // ---- Columns of the payment transactions report ----
  // It opens with the columns that fit the page; the button shows the rest of them.

  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly phone = injectPhone();
  private readonly room = signal(Number.POSITIVE_INFINITY);
  private resizes: ResizeObserver | null = null;
  protected readonly showAllColumns = signal(ReportsServerViewComponent.storedAllColumns());

  /** A phone shows every value behind the row's chevron, so there is nothing to switch there. */
  protected readonly canSwitchColumns = computed(() => !this.phone() && defaultReportView.width() > this.room());

  private static storedAllColumns(): boolean {
    try { return localStorage.getItem(ALL_COLUMNS_KEY) === '1'; } catch { return false; }
  }

  toggleAllColumns(): void {
    const all = !this.showAllColumns();
    this.showAllColumns.set(all);
    try { localStorage.setItem(ALL_COLUMNS_KEY, all ? '1' : '0'); } catch { /* private window: applies until the page closes */ }
  }

  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private apiService: ApiService
  ) {
    effect(() => defaultReportView.room.set(this.phone() || this.showAllColumns() ? Number.POSITIVE_INFINITY : this.room()));
    afterNextRender(() => {
      const element = this.content().nativeElement;
      const measure = () => this.room.set(element.clientWidth - TABLE_EXTRA);
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      this.resizes = new ResizeObserver(measure);
      this.resizes.observe(element);
    });
  }

  ngOnDestroy(): void {
    this.resizes?.disconnect();
    defaultReportView.room.set(Number.POSITIVE_INFINITY);
    defaultReportView.width.set(0);
  }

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
    // Add new entries to REPORT_TABS as reports are migrated to reports-server.
    this.reportTypes = [...REPORT_TABS];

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

  onReportTypeChange(value: PfSelectOption | string): void {
    const reportId = typeof value === 'string' ? value : value?.id as string;
    this.selectedReportType = this.reportTypes.find(r => r.id === reportId) || this.reportTypes[0];
    localStorage.setItem('selectedReportType', reportId);

    // Start each report from today's date
    const today = new Date();
    this.fromDate = this.formatDate(today);
    this.toDate   = this.formatDate(today);

    this.navigateToReport(reportId);
  }

  onCurrencyChange(value: PfSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.selectedCurrency = this.currencyOptions.find(c => c.id === id) || this.currencyOptions[0];
  }

  onStatusChange(value: PfSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.selectedStatus = this.statusOptions.find(s => s.id === id) || this.statusOptions[0];
  }

  onMerchantChange(value: PfSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.selectedMerchant = this.merchantOptions.find(m => m.id === id) || this.merchantOptions[0];
  }

  onAcquirerChange(value: PfSelectOption | string): void {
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

    // Only include date filters if set
    if (this.fromDate) filters.from_date = this.formatDateForAPI(this.fromDate);
    if (this.toDate)   filters.to_date   = this.formatDateForAPI(this.toDate);

    filters.curr_code      = this.selectedCurrency.id;
    filters.merchant_id    = this.selectedMerchant.id;
    filters.merchant_mid   = this.selectedMerchant.mid || '';
    filters.acquirer_id    = this.selectedAcquirer.id;
    filters.acquirer_code  = this.selectedAcquirer.code || '';
    filters.acquirer_name  = this.selectedAcquirer.id ? (this.selectedAcquirer.itemName || '') : '';
    filters.status         = this.selectedStatus.id;

    localStorage.setItem('reportFilters', JSON.stringify(filters));
    window.dispatchEvent(new CustomEvent('applyReportFilters', { detail: filters }));
  }

  resetFilters(): void {
    const today = new Date();
    this.fromDate = this.formatDate(today);
    this.toDate   = this.formatDate(today);
    this.selectedCurrency = this.currencyOptions[0];
    this.selectedStatus   = this.statusOptions[0];
    this.selectedMerchant = this.merchantOptions[0];
    this.selectedAcquirer = this.acquirerOptions[0];

    localStorage.removeItem('reportFilters');
    window.dispatchEvent(new CustomEvent('resetReportFilters', {
      detail: { reportType: this.selectedReportType?.id || '' }
    }));
  }

  private navigateToReport(reportType: string): void {
    this.router.navigate([reportType], { relativeTo: this.route });
  }

  get dateText(): string {
    if (!this.fromDate && !this.toDate) return '';
    return this.fromDate === this.toDate ? this.fromDate : `${this.fromDate || 'Any'} – ${this.toDate || 'Any'}`;
  }

  /** What a pill reads; the "All ..." choice counts as not set. */
  pillText(key: SharedFilter): string {
    const { selected } = this.sharedFilter(key);
    return selected?.id ? selected.itemName : '';
  }

  pillValue(key: SharedFilter): FilterValue {
    const { selected } = this.sharedFilter(key);
    return selected?.id ? { id: selected.id, itemName: selected.itemName } : null;
  }

  onPillOpened(key: SharedFilter, label: string): void {
    this.pillField = { key, label, data: this.sharedFilter(key).options.filter(o => o.id) };
    this.openPill = key;
  }

  onPillClosed(): void {
    this.openPill = '';
    this.pillField = null;
  }

  /** Nothing is fetched until the report button is pressed. */
  onPillPicked(key: SharedFilter, value: FilterValue): void {
    this.sharedFilter(key).change((value as PfSelectOption | null)?.id ?? '');
  }

  private sharedFilter(key: SharedFilter): { options: PfSelectOption[]; selected: PfSelectOption; change: (id: string) => void } {
    switch (key) {
      case 'currency': return { options: this.currencyOptions, selected: this.selectedCurrency, change: id => this.onCurrencyChange(id) };
      case 'merchant': return { options: this.merchantOptions, selected: this.selectedMerchant, change: id => this.onMerchantChange(id) };
      case 'acquirer': return { options: this.acquirerOptions, selected: this.selectedAcquirer, change: id => this.onAcquirerChange(id) };
      case 'status': return { options: this.statusOptions, selected: this.selectedStatus, change: id => this.onStatusChange(id) };
    }
  }
}
