import {
  CUSTOM_ELEMENTS_SCHEMA,
  Component,
  OnInit,
  OnDestroy, ChangeDetectorRef,
  inject,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { VmsTableComponent } from "../shared/components/data-components/vms-table/vms-table.component";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsButtonComponent } from "../shared/components/forms-components/vms-button/vms-button.component";
import { ApiService } from "../shared/services/api.service";
import { environment } from "../../environments/environment";
import { ActivatedRoute, Router, RouterOutlet, NavigationStart } from "@angular/router";
import { Subscription, forkJoin, of } from "rxjs";
import { catchError, retry } from "rxjs/operators";
import { VmsInputComponent } from "../shared/components/forms-components/vms-input/vms-input.component";
import { VmsModalComponent } from "../shared/components/layout-components/vms-modal/vms-modal.component";
import { TransactionViewComponent } from "./transaction-view/transaction-view.component";
import { VmsSelectComponent, VmsSelectOption } from "../shared/components/forms-components/vms-select/vms-select.component";
import { VmsDatePickerComponent } from "../shared/components/forms-components/vms-date-picker/vms-date-picker.component";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";
import moment from "moment-timezone";
import { PAYMENT_TRANSACTIONS_REPORT, ReportFieldSpec, ReportTemplate, ReportTemplateService } from "../reports-server/services/report-template.service";
import { ReportSectionsComponent, SectionItem } from "../reports-server/report-sections/report-sections.component";
import { ReportSectionsData } from "../reports-server/report-sections/report-sections.util";
import { DEFAULT_REPORT_TEMPLATE_NAME, SummaryTable, TemplateTable, buildDefaultTemplate, buildSummaryTables, buildTemplateTables, setSummaryPage } from "../reports-server/services/report-template-columns";

type DatePreset = 'today' | 'yesterday' | 'weekly' | 'monthly' | 'lastMonth' | 'custom';

@Component({
  selector: "app-transactions",
  standalone: true,
  imports: [
    CommonModule,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsButtonComponent,
    VmsInputComponent,
    RouterOutlet,
    FormsModule,
    VmsModalComponent,
    TransactionViewComponent,
    VmsSelectComponent,
    VmsDatePickerComponent,
    VmsToastComponent,
    ReportSectionsComponent,
  ],
  templateUrl: "./transactions.component.html",
  styleUrl: "./transactions.component.scss",
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
export class TransactionsComponent implements OnInit, OnDestroy {
    // Toast state
    showToast = false;
    toastMessage = '';
    toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

    // Export current filtered/sorted transaction list to Excel (mirrors the
    // merchant panel's Pay-In (All) export, but returns .xlsx instead of .csv).
    isExporting = false;
    /** Which format is running (Payment Transaction Report shows one button per format). */
    exportingFormat: 'xlsx' | 'pdf' | null = null;

    /**
     * Payment Transaction Report: PDF of what the page shows for the last searched filters.
     * The selected column sets are exported (one block each); with none selected, the Default template. Report sections are on-screen only. The PDF holds the first 5,000 transactions.
     */
    exportReport(format: 'pdf'): void {
      if (this.isExporting) { return; }
      if (this.hasPendingFilterChanges) {
        this.showErrorToast('You have unapplied filter changes. Click Search first, then Export.');
        return;
      }

      // Column sets and summaries are exported; report sections are on-screen only.
      const columnTemplateCodes = this.chosenTemplates().filter(t => t.kind !== 'section').map(t => t.code);
      const requestBody: Record<string, unknown> = {
        format,
        filters: this.filtermodel.filters,
        sortby: this.filtermodel.sortby,
        sortdirection: this.filtermodel.sortdirection,
        // No column set chosen: the server exports the Default template.
        ...(columnTemplateCodes.length > 0 ? { templateCodes: columnTemplateCodes } : {}),
      };

      this.isExporting = true;
      this.exportingFormat = format;
      this.ApiService['http'].post(`${this.API_URL}/reports/templates/export`, requestBody, { responseType: 'blob' as 'json' }).subscribe({
        next: (blob: any) => {
          const url = window.URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `payment-transactions_${moment().tz(this.TIMEZONE).format('YYYY-MM-DD')}.${format}`;
          link.click();
          window.URL.revokeObjectURL(url);

          this.isExporting = false;
          this.exportingFormat = null;
          this.showSuccessToast(`${format.toUpperCase()} exported successfully!`);
        },
        error: (err) => {
          console.error(`Error exporting transactions as ${format}:`, err);
          this.isExporting = false;
          this.exportingFormat = null;
          this.showErrorToast(err.status === 404
            ? 'No transactions found for the selected filters'
            : `Failed to export ${format.toUpperCase()}. Please try again.`);
        }
      });
    }

    exportToExcel(): void {
      if (this.isExporting) { return; }
      // The export mirrors the table, which shows the last *searched* filters. Exporting
      // while a dropdown/date change is still unapplied would hand back different rows
      // from the ones on screen, so ask for Search first.
      if (this.hasPendingFilterChanges) {
        this.showErrorToast('You have unapplied filter changes. Click Search first, then Export.');
        return;
      }

      const requestBody: Record<string, unknown> = {
        filters: this.filtermodel.filters,
        sortby: this.filtermodel.sortby,
        sortdirection: this.filtermodel.sortdirection,
      };
      // Payment Transaction Report: one sheet per selected template (none selected = the full export).
      // Dashboard-section templates are on-screen only; column sets and summaries each get a sheet.
      const columnTemplateCodes = this.chosenTemplates().filter(t => t.kind !== 'section').map(t => t.code);
      if (this.templateMode && columnTemplateCodes.length > 0) {
        requestBody['templateCodes'] = columnTemplateCodes;
      }

      this.isExporting = true;
      this.exportingFormat = 'xlsx';
      const apiUrl = `${this.API_URL}/base/transactions/export-excel`;

      this.ApiService['http'].post(apiUrl, requestBody, { responseType: 'blob' as 'json' }).subscribe({
        next: (blob: any) => {
          const url = window.URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          // Today's date in IST, like the filters (toISOString() would give the UTC date).
          link.download = `transactions_${moment().tz(this.TIMEZONE).format('YYYY-MM-DD')}.xlsx`;
          link.click();
          window.URL.revokeObjectURL(url);

          this.isExporting = false;
          this.exportingFormat = null;
          this.showSuccessToast('Transactions exported successfully!');
        },
        error: (err) => {
          console.error('Error exporting transactions:', err);
          this.isExporting = false;
          this.exportingFormat = null;
          if (err.status === 404) {
            this.showErrorToast('No transactions found for the selected filters');
          } else {
            this.showErrorToast('Failed to export transactions. Please try again.');
          }
        }
      });
    }

  private readonly router = inject(Router);
  // Optional so the component also works where no route is provided (plain unit tests).
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly templateService = inject(ReportTemplateService);
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  /** The server snaps every date filter to whole IST days, so dates are IST calendar days here too. */
  private readonly TIMEZONE = 'Asia/Kolkata';

  // Polling mechanism
  private pollingInterval: ReturnType<typeof setInterval> | null = null;
  private readonly POLLING_INTERVAL_MS = 13000;
  private routerSubscription: Subscription | null = null;

  // Track all active timeouts for cleanup
  private activeTimeouts: ReturnType<typeof setTimeout>[] = [];

  items: any[] = [];

  /**
   * Payment Transaction Report only (route data `templateReport`): shows a Template filter and, for
   * each template selected, a table with that template's columns (see Reports Server > Report Config).
   * Payments > Transactions leaves this off and is unchanged.
   */
  readonly templateMode = this.route?.snapshot.data['templateReport'] === true;
  templateOptions: VmsSelectOption[] = [];
  selectedTemplates: VmsSelectOption[] = [];
  templateTables: TemplateTable[] = [];
  /** Selected dashboard-section templates (in dashboard order) and the data they draw. */
  sectionItems: SectionItem[] = [];
  sectionsData: ReportSectionsData | null = null;
  sectionsLoading = false;
  sectionsFailed = false;
  private sectionsSub: Subscription | null = null;
  /** Selected summary (group-by) templates and the tables built from their results. */
  summaryCodes: string[] = [];
  summaryTables: SummaryTable[] = [];
  summariesLoading = false;
  summariesFailed = false;
  private summariesSub: Subscription | null = null;
  private catalogFields: ReportFieldSpec[] = [];
  private templates: ReportTemplate[] = [];
  private rawItems: any[] = [];

  private filterRequestSub: Subscription | null = null;

  isLoading = true;
  paginator = {
    page: 1,
    pageSize: 10,
    total: 0,
  };
  column: any[] = [
    {
      key: "status",
      label: "Status",
      width: "120px",
      type: "badge",
      sticky: true,
      badgeMapping: {
        colors: {
          CREATED: 'grey',
          Created: 'grey',
          CAPTURED: 'green',
          Captured: 'green',
          FAILED: 'red',
          Fail: 'red',
          FAIL: 'red',
          INPROGRESS: 'orange',
          Inprogress: 'orange',
          REFUNDED: 'blue',
          Refunded: 'blue',
          CANCELLED: 'darkred',
          Cancelled: 'darkred',
          PENDING: 'purple',
          Pending: 'purple',
          REFUND_PENDING: 'purple',
          Refund_Pending: 'purple',
          PARTIAL_REFUNDED: 'purple',
          Partial_Refunded: 'purple',
        },
      },
    },
    { key: "transaction_id", label: "Transaction ID", width: "120px", sticky: true },
    { key: "order_id", label: "Order ID", width: "190px", sticky: true },
    { key: "mid", label: "MID", width: "120px" },
    { key: "merchant_name", label: "Merchant Name", width: "200px" },
    { key: "emailMasked", label: "Email ID", width: "140px" },
    { key: "mobileMasked", label: "Mobile Number", width: "140px" },
    { key: "firstName", label: "First Name", width: "140px" },
    { key: "lastName", label: "Last Name", width: "140px" },
    { key: "xClientIp", label: "X-Client IP", width: "140px" },
    { key: "terminalName", label: "Terminal Name", width: "160px" },
    { key: "amount", label: "Amount", width: "100px", type: "number" },
    { key: "numberofpointsredeemed", label: "Points", width: "100px", type: "number" },
    { key: "pointAmount", label: "Point Amount", width: "120px", type: "number" },
    { key: "linkIdXlsTxnId", label: "LinkID_XLSTxnID", width: "160px" },
    { key: "acquirer_name", label: "Acquirer Name", width: "200px" },
    { key: "niOrderId", label: "Acquirer Order ID", width: "140px" },
    { key: "ratio", label: "Ratio", width: "90px" },
    { key: "paymentType", label: "Payment Type", width: "130px" },
    { key: "card_bin", label: "Card BIN", width: "110px" },
    { key: "card_type", label: "Card Brand", width: "120px" },
    { key: "binFrom", label: "BIN From", width: "110px" },
    { key: "binTo", label: "BIN To", width: "110px" },
    { key: "binStatus", label: "BIN Status", width: "110px" },
    { key: "cardType", label: "Card Type", width: "110px" },
    { key: "scheme", label: "Scheme", width: "110px" },
    { key: "type", label: "Type", width: "100px" },
    { key: "binDescription", label: "BIN Description", width: "180px" },
    { key: "currency", label: "Currency", width: "100px" },
    {
      key: "reconStatus",
      label: "Recon Status",
      width: "160px",
      type: "badge",
      badgeMapping: {
        colors: {
          PENDING: "purple",
          MATCHED: "green",
          MISMATCHED: "red",
        },
      },
    },
    { key: "initiated_on", label: "Transaction Start Date", width: "180px" },
    { key: "sftpFileName", label: "SFTP File Name", width: "180px" },
    { key: "failure_reason_message", label: "Failure Reason", width: "220px" },
    { key: "failure_step", label: "Failure Step", width: "140px" },
    { key: "failure_source", label: "Failure Source", width: "140px" },
  ];

  /** The widths declared above — a column never gets narrower than these. */
  private baseColumns: any[] | null = null;
  private measureCtx: CanvasRenderingContext2D | null | undefined;

  /** Pixel width of `text` in the table's font, or a per-character estimate when it can't be measured. */
  private textWidth(text: string): number {
    if (this.measureCtx === undefined) {
      this.measureCtx = null;
      if (typeof document !== 'undefined') {
        try {
          const ctx = document.createElement('canvas').getContext('2d');
          if (ctx) {
            const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
            ctx.font = `500 14px ${family}`; // header weight is the widest the table uses
            this.measureCtx = ctx;
          }
        } catch { /* no canvas (SSR / tests) — fall back to the estimate */ }
      }
    }
    return this.measureCtx ? this.measureCtx.measureText(text).width : text.length * 9;
  }

  /**
   * Each column keeps its declared width as a hard ceiling. A value wider than its column
   * is cut off with "…" (and the full value is shown in a tooltip on hover — see vms-table).
   * A column may still *shrink* below its declared width when every value on the current page
   * is short, which keeps the table compact without ever letting a long value stretch it out.
   */
  private fitColumnWidths(): void {
    this.baseColumns ??= this.column.map(col => ({ ...col }));
    const CELL_PADDING_PX = 28 + 6;  // 14px each side + rounding slack
    const BADGE_EXTRA_PX = 28;       // status pill padding
    this.column = this.baseColumns.map(col => {
      const declared = parseFloat(col.width) || 0;
      const widest = Math.max(
        this.textWidth(String(col.label)),
        ...this.items.map(row => this.textWidth(String(row[col.key] ?? ''))),
      );
      const fit = Math.ceil(widest + CELL_PADDING_PX + (col.type === 'badge' ? BADGE_EXTRA_PX : 0));
      // Never grow past the declared width — that's what makes long values truncate with "…".
      return { ...col, width: `${Math.min(fit, declared)}px` };
    });
  }

  merchants: { mid: string; name: string }[] = [];
  acquirers: { code: string; name: string }[] = [];
  whitelabels: { app_name: string }[] = [];

  // Real, distinct order.status values in use (see loadStatusOptions) — NOT the
  // `status_codes` master, which is an unrelated acquirer/response-code table
  // (Masters ▸ Status Codes) and doesn't line up with the order lifecycle
  // statuses the table's badges and this filter actually match against.
  // No fake "All Statuses" entry here — with multi-select, an empty selection
  // already means "no filter" (see the field's placeholder), and `enableCheckAll`
  // gives an explicit Select All / Deselect All toggle in the dropdown itself.
  statusOptions: VmsSelectOption[] = [];

  get merchantOptions(): VmsSelectOption[] {
    return this.merchants.map(m => ({ id: m.name, itemName: m.name }));
  }

  get acquirerOptions(): VmsSelectOption[] {
    const seen = new Set<string>();
    // Dropdown options come ONLY from the acquirer master table (this.acquirers),
    // shown by name (never by code). No order-derived values are merged in here —
    // that previously let stale/orphaned order acquirer_name values (e.g. "N-Genius")
    // leak into the list even though they don't match any master record.
    return this.acquirers
      .map(a => String(a.name ?? '').trim())
      .filter(n => n && !seen.has(n.toUpperCase()) && seen.add(n.toUpperCase()))
      .sort((a, b) => a.localeCompare(b))
      .map(n => ({ id: n, itemName: n }));
  }

  get whitelabelOptions(): VmsSelectOption[] {
    return this.whitelabels.map(w => ({ id: w.app_name, itemName: w.app_name }));
  }

  // Quick date-range presets + explicit From/To pickers. A date is null while the
  // picker is cleared; Search refuses to run until both are set (see validateFilters).
  selectedPreset: DatePreset = 'today';
  from_date: Date | null = this.istToday();
  to_date: Date | null = this.istToday();
  maxDate: Date = this.istToday();

  /** India's current calendar day as a local-midnight Date (what the date picker produces). */
  private istToday(): Date {
    const m = moment().tz(this.TIMEZONE);
    return new Date(m.year(), m.month(), m.date());
  }

  // Terminal filter
  terminalOptions: VmsSelectOption[] = [];
  selectedTerminalIds: VmsSelectOption[] = [];

  // Status/Merchant/Acquirer/Whitelabel are multi-select
  selectedStatuses: VmsSelectOption[] = [];
  selectedMerchants: VmsSelectOption[] = [];
  selectedAcquirers: VmsSelectOption[] = [];
  selectedWhitelabels: VmsSelectOption[] = [];

  /** Filters as of the last Search / Reset. Requests (pagination, page size, polling)
   * are built from this, so changing a dropdown, date or popup field never reaches the
   * API until Search is clicked. */
  private applied = {
    fromDate: this.istToday() as Date | null,
    toDate: this.istToday() as Date | null,
    /** Preset the dates came from; a 'today' range rolls over at midnight (see rollOverTodayIfNeeded). */
    preset: 'today' as DatePreset,
    terminals: [] as VmsSelectOption[],
    statuses: [] as VmsSelectOption[],
    merchants: [] as VmsSelectOption[],
    acquirers: [] as VmsSelectOption[],
    whitelabels: [] as VmsSelectOption[],
    filters: {} as any,
  };

  /** True while a dropdown/date has been changed but Search hasn't been clicked yet. */
  private hasPendingFilterChanges = false;

  /** Copies the current filter inputs into the snapshot used for requests. */
  private commitFilters(): void {
    this.hasPendingFilterChanges = false;
    // Pasted values often carry stray spaces, which would never match exactly.
    const filters = Object.fromEntries(
      Object.entries(this.filters).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]),
    );
    this.filters = filters;
    this.applied = {
      fromDate: this.from_date,
      toDate: this.to_date,
      preset: this.selectedPreset,
      terminals: [...this.selectedTerminalIds],
      statuses: [...this.selectedStatuses],
      merchants: [...this.selectedMerchants],
      acquirers: [...this.selectedAcquirers],
      whitelabels: [...this.selectedWhitelabels],
      filters: { ...filters },
    };
  }

  /** Why the current inputs can't be searched yet, or null when they're fine. */
  private validateFilters(): string | null {
    if (!this.from_date || !this.to_date) {
      return 'Please select both a From and a To date.';
    }
    if (this.from_date.getTime() > this.to_date.getTime()) {
      return 'From date cannot be after To date.';
    }
    const rawAmount = String(this.filters.amount ?? '').trim();
    if (rawAmount && this.parseAmountMinor(rawAmount) === null) {
      return 'Amount must be a number with up to 2 decimals, e.g. 1500 or 1,500.50.';
    }
    return null;
  }

  // Search popup state
  isSearchPopupOpen = false;

  ngOnInit(): void {
    // Subscribe to router events to cleanup on navigation
    this.routerSubscription = this.router.events.subscribe(event => {
      if (event instanceof NavigationStart) {
        this.cleanupAllTimers();
      }
    });

    // The table doesn't depend on any dropdown (the first search has no filters), so it loads
    // straight away instead of waiting for — and being stuck behind — four lookup calls.
    this.setPreset('today');
    this.commitFilters();
    this.filterdata(true);
    this.startPolling();

    // Load all required data using common method to reduce duplication
    this.loadDropdownData('merchant', ['mid', 'name'], (data) => this.merchants = data);
    this.loadDropdownData('acquirer', ['code', 'name'], (data) => this.acquirers = data);
    this.loadDropdownData('whitelabel', ['app_name'], (data) => this.whitelabels = data);
    this.loadStatusOptions();

    this.loadTerminals();
    if (this.templateMode) {
      this.loadTemplates();
    }
  }

  private loadTemplates(): void {
    // Column specs for the default view, even for columns no template carries.
    this.templateService.fields().subscribe({
      next: fields => {
        this.catalogFields = fields;
        this.rebuildTemplateTables();
        this.cdr.detectChanges();
      },
      error: err => console.error('Error loading report fields:', err),
    });
    this.templateService.list(PAYMENT_TRANSACTIONS_REPORT, 'active').subscribe({
      next: templates => {
        this.templates = templates;
        this.templateOptions = templates.map(t => ({ id: t.code, itemName: t.name }));
        // Drop a selection whose template has since been removed or deactivated.
        this.selectedTemplates = this.selectedTemplates.filter(sel => this.templateOptions.some(o => o.id === sel.id));
        this.rebuildTemplateTables();
        this.cdr.detectChanges();
      },
      error: err => console.error('Error loading report templates:', err),
    });
  }

  /** Choosing templates re-shapes what is on screen; column tables reuse the rows already loaded. */
  onTemplateChange(event: any): void {
    this.selectedTemplates = event || [];
    this.rebuildTemplateTables();
    this.loadSections();
    this.loadSummaries();
    this.cdr.detectChanges();
  }

  /** The selected templates, in the order the Report Config lists them. */
  private chosenTemplates(): ReportTemplate[] {
    const picked = new Set(this.selectedTemplates.map(sel => String(sel.id)));
    return this.templates.filter(t => picked.has(t.code));
  }

  private rebuildTemplateTables(): void {
    const chosen = this.chosenTemplates();
    this.sectionItems = chosen
      .filter(t => t.kind === 'section' && t.section)
      .map(t => ({ code: t.code, name: t.name, section: t.section as SectionItem['section'] }));
    this.summaryCodes = chosen.filter(t => t.kind === 'summary').map(t => t.code);

    // No template selected → the Default template (editable in Report Config), shown under the report's
    // own name. If it can't be loaded, fall back to the built-in default columns so the report is never blank.
    if (chosen.length === 0) {
      const seeded = this.templates.find(t => t.isDefault && t.kind === 'columns');
      const base = seeded ?? buildDefaultTemplate(this.templates, this.catalogFields);
      this.templateTables = base ? buildTemplateTables([{ ...base, name: DEFAULT_REPORT_TEMPLATE_NAME }], this.rawItems) : [];
      return;
    }
    // Only report sections picked → just those, no transactions table.
    this.templateTables = buildTemplateTables(chosen.filter(t => t.kind === 'columns'), this.rawItems);
  }

  /**
   * Fetches the selected report sections for the filters last searched. They depend on neither the
   * page nor the 13-second refresh, so this runs only on a new search or a new selection.
   */
  private loadSections(): void {
    this.sectionsSub?.unsubscribe();
    const ids = this.sectionItems.map(item => item.section);
    if (!this.templateMode || ids.length === 0) {
      this.sectionsData = null;
      this.sectionsLoading = false;
      this.sectionsFailed = false;
      return;
    }
    this.sectionsLoading = true;
    this.sectionsFailed = false;
    this.sectionsSub = this.templateService.sections(this.filtermodel.filters, ids).subscribe({
      next: data => {
        this.sectionsData = data;
        this.sectionsLoading = false;
        this.cdr.detectChanges();
      },
      error: err => {
        console.error('Error loading report sections:', err);
        this.sectionsLoading = false;
        this.sectionsFailed = true;
        this.cdr.detectChanges();
      },
    });
  }

  /** A summary's pager: the groups are already loaded, so this only changes which ones are shown. */
  onSummaryPage(table: SummaryTable, event: { page: number; pageSize: number }): void {
    setSummaryPage(table, event.page, event.pageSize);
    this.cdr.detectChanges();
  }

  /**
   * Fetches the selected summaries (group-by tables) for the filters last searched. Like the report
   * sections, they depend on neither the page nor the refresh, so this runs on a new search or selection.
   */
  private loadSummaries(): void {
    this.summariesSub?.unsubscribe();
    if (!this.templateMode || this.summaryCodes.length === 0) {
      this.summaryTables = [];
      this.summariesLoading = false;
      this.summariesFailed = false;
      return;
    }
    this.summariesLoading = true;
    this.summariesFailed = false;
    this.summariesSub = this.templateService.summaries(this.filtermodel.filters, this.summaryCodes).subscribe({
      next: results => {
        this.summaryTables = buildSummaryTables(results);
        this.summariesLoading = false;
        this.cdr.detectChanges();
      },
      error: err => {
        console.error('Error loading report summaries:', err);
        this.summaryTables = [];
        this.summariesLoading = false;
        this.summariesFailed = true;
        this.cdr.detectChanges();
      },
    });
  }

  // Status dropdown options — the distinct `status` values actually present on
  // orders (grouped server-side), so every real status shows up and nothing
  // stale/unused from a different master list leaks in.
  private loadStatusOptions(): void {
    const day = moment().format('YYYY-MM-DD');
    forkJoin({
      used: this.ApiService.post(this.API_URL + '/base/filter/status/count/statistics', {}).pipe(catchError(() => of(null))),
      all: this.ApiService.post(this.API_URL + '/base/dashboard/filter-options', { fromDate: day, toDate: day }).pipe(catchError(() => of(null))),
    }).subscribe(({ used, all }: any) => {
      const rows: any[] = Array.isArray(used) ? used : (used?.data || []);
      const fo = all?.data ?? {};
      // Group case-/whitespace-insensitively so "Success" / "SUCCESS" / " success"
      // list once. The option id keeps every raw spelling ('|'-joined) because the
      // filter matches status exactly; applyBasicFilters splits it back out.
      const raw = [...(fo.statuses || []).map((o: any) => o.value), ...rows.map(r => r._id)]
        .filter((v): v is string => typeof v === 'string' && v.trim() !== '');
      const groups = new Map<string, { label: string; variants: string[] }>();
      raw.forEach(v => {
        const key = v.trim().toUpperCase();
        const g = groups.get(key) ?? { label: v.trim(), variants: [] };
        if (!g.variants.includes(v)) g.variants.push(v);
        groups.set(key, g);
      });
      this.statusOptions = [...groups.values()]
        .map(g => ({ id: g.variants.join('|'), itemName: g.label }))
        .sort((a, b) => a.itemName.localeCompare(b.itemName));
      this.cdr.detectChanges();
    });
  }

  // Terminal dropdown options — from a lightweight endpoint that returns only
  // name + api_key (the generic /base/filter returned whole terminal documents,
  // logos included, which timed out on slower connections). Retried a couple of
  // times so a transient timeout doesn't leave the dropdown empty.
  private loadTerminals(): void {
    this.ApiService.post(this.API_URL + '/base/filter/terminal/options', {}).pipe(
      retry({ count: 2, delay: 1500 }),
    ).subscribe({
      next: (res: any) => {
        const items: any[] = Array.isArray(res) ? res : (res?.data || []);
        // Several terminal records can share a name (e.g. "Default"), so list
        // each name once; its id carries every api_key, joined by '|'.
        // Names are compared case-insensitively so "Default" / "default" merge.
        const byName = new Map<string, { name: string; keys: string[] }>();
        items.forEach((t: any) => {
          const name = String(t.name ?? '').trim() || 'Default';
          const entry = byName.get(name.toUpperCase()) ?? { name, keys: [] };
          if (t.api_key && !entry.keys.includes(t.api_key)) entry.keys.push(t.api_key);
          byName.set(name.toUpperCase(), entry);
        });
        // A name with no api_key on any record can't be filtered on (its id would be empty
        // and match nothing), so it isn't offered.
        this.terminalOptions = [...byName.values()]
          .filter(e => e.keys.length > 0)
          .map(e => ({ id: e.keys.join('|'), itemName: e.name }));
        this.cdr.detectChanges();
      },
      error: () => {
        this.terminalOptions = [];
        this.cdr.detectChanges();
      },
    });
  }

  private loadDropdownData(model: string, fields: string[], assignCallback: (data: any[]) => void): void {
    this.ApiService.post(this.API_URL + "/base/list", { model, fields }).subscribe({
      next: (res: any) => {
        assignCallback(res?.data?.items || []);
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error(`Error fetching ${model} data:`, err);
        assignCallback([]);
        this.cdr.detectChanges();
      },
    });
  }

  ngOnDestroy(): void {

    this.cleanupAllTimers();
  }

  private cleanupAllTimers(): void {
    // Stop polling interval
    this.stopPolling();
    this.filterRequestSub?.unsubscribe();
    this.filterRequestSub = null;
    
    // Clear all active timeouts
    this.activeTimeouts.forEach(timeout => clearTimeout(timeout));
    this.activeTimeouts = [];
    
    // Unsubscribe from router events
    if (this.routerSubscription) {
      this.routerSubscription.unsubscribe();
      this.routerSubscription = null;
    }
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    const timeout = setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
    this.activeTimeouts.push(timeout);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    const timeout = setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
    this.activeTimeouts.push(timeout);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  private startPolling(): void {
    this.stopPolling(); // Clear any existing interval
    this.pollingInterval = setInterval(() => {
      // Only poll on page 1 (don't disturb navigation) and not while filter changes await Search
      if (this.paginator.page === 1 && !this.isLoading && !this.hasPendingFilterChanges) {
        this.rollOverTodayIfNeeded();
        this.filterdata(false); // Don't reset page when polling
      }
    }, this.POLLING_INTERVAL_MS);
  }

  /** A tab left open past midnight on "Today" would keep polling yesterday; move it to the new day. */
  private rollOverTodayIfNeeded(): void {
    const today = this.istToday();
    this.maxDate = today;
    if (this.applied.preset !== 'today' || this.applied.toDate?.getTime() === today.getTime()) {
      return;
    }
    this.applied = { ...this.applied, fromDate: today, toDate: today };
    if (this.selectedPreset === 'today') {
      this.from_date = today;
      this.to_date = today;
      this.cdr.detectChanges();
    }
  }

  private stopPolling(): void {
    if (this.pollingInterval) {

      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
  }

  // Public methods to control polling
  public startDataPolling(): void {
    this.startPolling();
  }

  public stopDataPolling(): void {
    this.stopPolling();
  }




  private schedulePollingRestart(delay = 1000): void {
    const timeout = setTimeout(() => {
      this.startPolling();
    }, delay);
    this.activeTimeouts.push(timeout);
  }

  /** Quick date-range presets. They only fill the From/To dates — the Search button runs the search. */
  setPreset(preset: DatePreset): void {
    this.selectedPreset = preset;
    if (preset === 'custom') { return; }

    // Worked out in IST, like the server's day boundaries, so "Today" is India's today
    // whatever timezone the browser is in.
    const now = moment().tz(this.TIMEZONE);
    let from = now.clone();
    let to = now.clone();

    switch (preset) {
      case 'yesterday':
        from = now.clone().subtract(1, 'day');
        to = from.clone();
        break;
      case 'weekly':
        from = now.clone().subtract(6, 'days');
        break;
      case 'monthly':
        from = now.clone().startOf('month');
        break;
      case 'lastMonth':
        // Whole previous calendar month, e.g. 1–31 Aug when today is in September.
        from = now.clone().subtract(1, 'month').startOf('month');
        to = now.clone().subtract(1, 'month').endOf('month');
        break;
    }

    this.from_date = new Date(from.year(), from.month(), from.date());
    this.to_date = new Date(to.year(), to.month(), to.date());
    this.hasPendingFilterChanges = true;
  }

  /** A picker value as a valid Date, or null when it was cleared / unparseable. */
  private toDateOrNull(value: Date | string | null | undefined): Date | null {
    if (value === null || value === undefined || value === '') { return null; }
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  onFromDateChange(date: Date | string | null): void {
    this.from_date = this.toDateOrNull(date);
    this.selectedPreset = 'custom';
    this.hasPendingFilterChanges = true;
  }

  onToDateChange(date: Date | string | null): void {
    this.to_date = this.toDateOrNull(date);
    this.selectedPreset = 'custom';
    this.hasPendingFilterChanges = true;
  }

  onTerminalChange(event: any): void {
    this.selectedTerminalIds = event || [];
    this.hasPendingFilterChanges = true;
  }

  onStatusChange(event: any): void {
    this.selectedStatuses = event || [];
    this.hasPendingFilterChanges = true;
  }

  onMerchantChange(event: any): void {
    this.selectedMerchants = event || [];
    this.hasPendingFilterChanges = true;
  }

  onAcquirerChange(event: any): void {
    this.selectedAcquirers = event || [];
    this.hasPendingFilterChanges = true;
  }

  onWhitelabelChange(event: any): void {
    this.selectedWhitelabels = event || [];
    this.hasPendingFilterChanges = true;
  }

  /** "Search" button in the filter bar — applies Terminal/Status/Date changes. */
  onSearchFilters(): void {
    const problem = this.validateFilters();
    if (problem) {
      this.showErrorToast(problem);
      return;
    }
    this.stopPolling();
    this.commitFilters();
    this.filterdata(true);
    this.schedulePollingRestart();
  }

  // Method to clear all filters programmatically (for external calls)
  clearAllFilters(): void {
    this.clearAllFiltersCommon();
    this.commitFilters();
    this.filterdata(true);
  }

  private clearAllFiltersCommon(): void {
    // Reset all filter objects
    Object.keys(this.filters).forEach((key) => {
      this.filters[key] = "";
    });

    this.selectedTerminalIds = [];
    this.selectedStatuses = [];
    this.selectedMerchants = [];
    this.selectedAcquirers = [];
    this.selectedWhitelabels = [];
    this.selectedPreset = 'today';
    const today = this.istToday();
    this.from_date = today;
    this.to_date = today;
    this.maxDate = today;

    // filtermodel.filters is left alone: it always describes the request last sent, which
    // Export reads. filterdata() rebuilds it when the reset search runs.

    // Trigger data refresh
    this.cdr.detectChanges();
  }

  // Open search popup
  openSearchPopup(): void {
    this.stopPolling(); // don't let polling pick up half-typed values
    // The popup edits a draft that starts from what is currently applied.
    this.filters = { ...this.filters, ...this.applied.filters };
    this.isSearchPopupOpen = true;
  }

  // Close search popup
  closeSearchPopup(): void {
    this.isSearchPopupOpen = false;
    // Closing without Search discards the draft — otherwise the typed-but-never-searched
    // values would be applied by the next click on the main Search button.
    this.filters = { ...this.filters, ...this.applied.filters };
    this.startPolling();
  }

  // Handle search from popup
  onSearchFromPopup(_searchData?: any): void {
    const problem = this.validateFilters();
    if (problem) {
      this.showErrorToast(problem);
      return; // stay open so the value can be corrected
    }
    this.commitFilters();
    this.filterdata(true);
    this.closeSearchPopup();
  }

  /** Labels for the advanced-search fields, in the order the popup lists them. */
  private readonly ADVANCED_FILTER_LABELS: Record<string, string> = {
    trans_id: 'Transaction ID',
    order_id: 'Order ID',
    email: 'Email',
    amount: 'Amount',
    upi: 'UPI',
    phone: 'Phone',
    name: 'Customer Name',
    paymentMethod: 'Payment Type',
    xClientIp: 'X-Client IP',
  };

  /** Advanced-search values currently applied to the table, shown as removable chips. */
  get advancedFilterChips(): { key: string; label: string; value: string }[] {
    return Object.entries(this.ADVANCED_FILTER_LABELS)
      .map(([key, label]) => ({ key, label, value: String(this.applied.filters[key] ?? '').trim() }))
      .filter(chip => chip.value);
  }

  removeAdvancedFilter(key: string): void {
    this.stopPolling();
    this.filters = { ...this.filters, [key]: '' };
    // Only this filter changes; any unapplied dropdown/date edits stay unapplied.
    this.applied = { ...this.applied, filters: { ...this.applied.filters, [key]: '' } };
    this.filterdata(true);
    this.schedulePollingRestart();
  }

  onPageClick(event: { page: number; pageSize: number }) {
    // Stop polling during manual page navigation
    this.stopPolling();

    // Update paginator state
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;

    // Update filter model for API (backend expects 1-based page numbers)
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;

    // Load data for the selected page without resetting pagination
    this.filterdata(false);

    // Restart polling after page navigation (with a delay)
    this.schedulePollingRestart(2000);
  }

  // Event handlers required by template
  rowSelected(_event: any) { } // NOSONAR
  allRowsSelected(_event: any) { } // NOSONAR
  emitAttribute(_event: any) { } // NOSONAR
  iconClick(_event: any) { } // NOSONAR

  filters: any = {
    trans_id: "",
    merchant_order_token: "",
    customer_email: "",
    amount: "",
    vpa: "",
    customer_mobile: "",
    customer_first_name: "",
    payment_method_details: "",
    transaction_id: "",
    order_id: "",
    email: "",
    upi: "",
    phone: "",
    name: "",
    paymentMethod: "",
    xClientIp: "",
  };
  filtermodel: any = {
    model: "order_model",
    filters: {},
    sortby: "createdAt",
    page: 1, // Backend expects 1-based page numbers
    pagesize: 10,
    sortdirection: -1,
    fields: [],
    csv: "",
    // This list never renders the per-status amount/count summary the
    // backend can also compute — skip that extra full-match-set group-by.
    skipStatusSummary: true,
  };

  /** Enter inside a filter text field must not run (or submit) a search — it only
   * runs from the Search buttons. Buttons and dropdowns keep their own Enter handling. */
  blockEnterInField(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  filterdata(resetPage = true) {
    const apiUrl = `${this.API_URL}/base/filter`;

    this.prepareFilterRequest(resetPage);
    this.applyAllFilters();
    this.applyDateFilter();

    this.isLoading = true;

    // Only the latest request may update the table. A slower earlier request (e.g. a
    // background poll started before a Search) used to land afterwards and overwrite a
    // "no results" search with the previous filter's rows and total.
    this.filterRequestSub?.unsubscribe();
    this.filterRequestSub = this.ApiService.post(apiUrl, this.filtermodel).subscribe({
      next: (res: any) => {
        this.isLoading = false;
        this.handleFilterResponse(res, resetPage);
      },
      error: (err) => {
        console.error("❌ Error loading table data:", err);
        this.isLoading = false;
        // Don't leave the previous filter's rows/pagination on screen after a failed search.
        this.items = [];
        this.paginator.total = 0;
        this.cdr.detectChanges();
      }
    });
  }

  private prepareFilterRequest(resetPage: boolean): void {
    if (resetPage) {
      this.paginator.page = 1;
      this.filtermodel.page = 1;
    }

    this.filtermodel.page = this.paginator.page;
    this.filtermodel.pagesize = this.paginator.pageSize;
    this.filtermodel.filters = {};
  }

  private applyAllFilters(): void {
    this.applyBasicFilters();
    this.applyAmountFilter();
    this.applyAdditionalFilters();
    this.applyTerminalFilter();
  }

  private applyTerminalFilter(): void {
    if (this.applied.terminals && this.applied.terminals.length > 0) {
      this.filtermodel.filters["api_key"] = { $in: this.applied.terminals.flatMap(t => String(t.id).split('|')) };
    }
  }

  private applyBasicFilters(): void {
    if (this.applied.statuses.length > 0) {
      this.filtermodel.filters["status"] = { $in: this.applied.statuses.flatMap(s => String(s.id).split('|')) };
    }
    if (this.applied.merchants.length > 0) {
      this.filtermodel.filters["merchant.name"] = { $in: this.applied.merchants.map(m => m.itemName) };
    }
    if (this.applied.acquirers.length > 0) {
      // Orders store acquirer_name in mixed case / with stray spaces, so an exact
      // $in would miss rows. A "/pattern/" string is turned into a case-insensitive
      // RegExp by both /base/filter and the Excel export, keeping list and export in sync.
      // Also match the acquirer's code, since some orders store the code rather than the name.
      const selected = this.applied.acquirers.flatMap(a => {
        const name = String(a.itemName).trim();
        const master = this.acquirers.find(m => String(m.name ?? '').trim().toUpperCase() === name.toUpperCase());
        return master?.code ? [name, String(master.code).trim()] : [name];
      });
      const names = [...new Set(selected.map(n => this.escapeRegex(n)))];
      this.filtermodel.filters["acquirer_name"] = `/^\\s*(${names.join("|")})\\s*$/`;
    }
    if (this.applied.filters.trans_id) {
      this.filtermodel.filters["trans_id"] = this.literal(this.applied.filters.trans_id);
    }
    if (this.applied.filters.merchant_order_token || this.applied.filters.order_id) {
      const orderValue = this.applied.filters.order_id || this.applied.filters.merchant_order_token;
      this.filtermodel.filters["merchant_order_token"] = this.literal(orderValue);
    }
    if (this.applied.filters.customer_email || this.applied.filters.email) {
      const emailValue = String(this.applied.filters.email || this.applied.filters.customer_email).trim();
      // E-mails are stored as typed ("Abc@Gmail.com ", "abc@gmail.com"), and the summary's Email ID
      // group folds case and spaces. Match the same way (the server makes "/…/" case-insensitive),
      // so the filtered list and its summary agree with the unfiltered summary's count.
      this.filtermodel.filters["customer_email"] = `/^\\s*${this.escapeRegex(emailValue)}\\s*$/`;
    }
  }

  /**
   * "1500", "1,500.50", "₹1500", ".5" and "5." as an integer in minor units (paise/fils), or
   * null when it isn't a plain amount with at most 2 decimals. Rounded rather than just
   * multiplied: 19.99 * 100 is 1998.9999999999998, which would never match the stored 1999.
   */
  private parseAmountMinor(raw: string): number | null {
    const cleaned = String(raw).replace(/[\s,₹$€£]/g, '');
    if (!/^-?(\d+\.?\d{0,2}|\.\d{1,2})$/.test(cleaned)) {
      return null;
    }
    const value = Number.parseFloat(cleaned);
    return Number.isFinite(value) ? Math.round(value * 100) : null;
  }

  private applyAmountFilter(): void {
    const raw = String(this.applied.filters.amount ?? '').trim();
    if (!raw) { return; }
    const minor = this.parseAmountMinor(raw);
    if (minor !== null) {
      this.filtermodel.filters["amount"] = minor;
    }
  }

  /**
   * The server treats any string starting with "/" as a case-insensitive RegExp. Free text that
   * happens to start with "/" is sent as an escaped, anchored pattern so it matches literally
   * instead of being interpreted (or throwing on an invalid pattern).
   */
  private literal(value: unknown): string {
    const text = String(value);
    return text.startsWith("/") ? `/^${this.escapeRegex(text)}$/` : text;
  }

  private applyAdditionalFilters(): void {
    if (this.applied.filters.xClientIp) {
      this.filtermodel.filters["x_client_ip_address"] = this.literal(this.applied.filters.xClientIp);
    }
    if (this.applied.filters.upi) {
      this.filtermodel.filters["payment_method_details.upi.vpa"] = this.literal(this.applied.filters.upi);
    }
    if (this.applied.filters.phone) {
      this.filtermodel.filters["customer_mobile"] = this.literal(this.applied.filters.phone);
    }
    if (this.applied.filters.name) {
      this.filtermodel.filters["customer_first_name"] = this.literal(this.applied.filters.name);
    }
    if (this.applied.filters.paymentMethod?.trim()) {
      // "/.../" is turned into a case-insensitive RegExp by the base filter
      const method = this.applied.filters.paymentMethod.trim().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      this.filtermodel.filters["payment_type"] = `/^${method}$/`;
    }
    if (this.applied.whitelabels.length > 0) {
      this.filtermodel.filters["whitelabel_name.app_name"] = { $in: this.applied.whitelabels.map(w => w.itemName) };
    }
    if (this.applied.filters.transaction_id) {
      this.filtermodel.filters["transaction_id"] = this.literal(this.applied.filters.transaction_id);
    }
  }

  /** Escapes RegExp special characters so user input is matched literally. */
  private escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }

  private applyDateFilter(): void {
    if (!this.applied.fromDate && !this.applied.toDate) {
      return;
    }

    const range: any = {};
    if (this.applied.fromDate) {
      range.$gte = this.istDayBound(this.applied.fromDate, false);
    }
    if (this.applied.toDate) {
      range.$lte = this.istDayBound(this.applied.toDate, true);
    }
    this.filtermodel.filters["createdAt"] = range;
  }

  /**
   * Start/end of the picked calendar day *in IST*, as an ISO instant. The server snaps these to
   * IST days, so using the browser's own midnight would pull in an extra day (or drop one)
   * for anyone not in IST.
   */
  private istDayBound(date: Date, endOfDay: boolean): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return new Date(`${day}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+05:30`).toISOString();
  }

  private handleFilterResponse(res: any, resetPage: boolean): void {
    this.rawItems = res.data["items"] || [];
    this.items = this.mapResponseToItems(this.rawItems);
    this.fitColumnWidths();
    if (this.templateMode) {
      this.rebuildTemplateTables();
      if (resetPage) {
        this.loadSections();
        this.loadSummaries();
      }
    }

    // No rows on the current page: with no matches at all there is nothing to paginate;
    // on a page past the end (results shrank), fall back to the first page.
    if (this.items.length === 0) {
      if (this.paginator.page > 1) {
        this.paginator.page = 1;
        this.paginator.total = 0;
        this.cdr.detectChanges();
        this.filterdata(false);
        return;
      }
      this.paginator.total = 0;
      this.isLoading = false;
      this.cdr.detectChanges();
      return;
    }

    this.updatePaginationTotal(res, resetPage);

    this.isLoading = false;
    this.cdr.detectChanges();
  }

  // Masking is done here (rather than a per-cell reveal toggle) because vms-table
  // only renders plain text/number/date/badge/action/img cells.
  private maskEmail(email: string): string {
    if (!email) return "-";
    const [user, domain] = email.split("@");
    if (!domain) return email;
    const visible = user.substring(0, 1);
    return `${visible}***@${domain}`;
  }

  private maskMobile(mobile: string): string {
    if (!mobile) return "-";
    const str = String(mobile);
    if (str.length <= 4) return str;
    return `${str.substring(0, 2)}${"*".repeat(str.length - 4)}${str.substring(str.length - 2)}`;
  }

  private mapResponseToItems(items: any[]): any[] {
    return items.map((item: any) => this.mapItem(item));
  }

  // `orDash` blanks any falsy value (0 and '' included); `nullDash` only null/undefined.
  private mapItem(item: any): any {
    const orDash = (v: any) => v || "-";
    return {
      id: item.id || item._id || item.trans_id,
      transaction_id: orDash(item.trans_id),
      order_id: orDash(item.merchant_order_token),
      customer_email: item.customer_email,
      customer_mobile: item.customer_mobile,
      emailMasked: this.maskEmail(item.customer_email),
      mobileMasked: this.maskMobile(item.customer_mobile),
      firstName: orDash(item.customer_first_name),
      lastName: orDash(item.customer_last_name),
      // The payment API may store one IP or a list of them.
      xClientIp: orDash(Array.isArray(item.x_client_ip_address)
        ? item.x_client_ip_address.filter(Boolean).join(", ")
        : item.x_client_ip_address),
      terminalName: orDash(item.terminal_name),
      // createdAt is stored in the merchant's timezone: show it exactly as stored, no zone conversion.
      initiated_on: item.createdAt ? moment.utc(item.createdAt).format("DD/MM/YYYY, HH:mm:ss") : "-",
      merchant_name: orDash(item.merchant?.name),
      acquirer_name: this.resolveAcquirerName(item.acquirer_name),
      currency: orDash(item.curr_code),
      amount: item.amount == null ? "-" : (item.amount / 100).toLocaleString(),
      numberofpointsredeemed: orDash(item.numberofpointsredeemed),
      pointAmount: item.point_amount ?? "-",
      linkIdXlsTxnId: orDash(item.LinkID_XLSTxnID),
      // ul_acquirer_transaction_id wins when it has a value; otherwise the existing acquirer order id.
      niOrderId: orDash(this.firstFilled(item.ul_acquirer_transaction_id, item.acquirer_transaction_id, item.ni_order_id)),
      ratio: orDash(item.ratio),
      paymentType: orDash(item.payment_type || item.payment_method_details?.type),
      card_bin: item.card_details?.card_bin || '-',
      card_type: item.card_details?.card_type || '-',
      ...this.binColumns(item.mrt_card_bin),
      reconStatus: item.recon_status || "NOT RECONCILED",
      sftpFileName: orDash(item.file_name?.reconFile),
      mid: orDash(item.merchant?.mid),
      failure_reason_message: orDash(item.failure_reason?.message),
      failure_step: orDash(item.failure_reason?.step),
      failure_source: orDash(item.failure_reason?.source),
      status: orDash(item.status),
    };
  }

  /** The first value that isn't null, undefined or blank. */
  private firstFilled(...values: any[]): any {
    return values.find(v => v !== null && v !== undefined && String(v).trim() !== "");
  }

  /**
   * Orders sometimes store the acquirer's code (e.g. "NI") in acquirer_name instead of its
   * name (e.g. "N-Genius"), so the table shows a code for some rows and a name for others.
   * Resolve against the acquirer master list by name OR code and always display the name;
   * if nothing matches, fall back to whatever raw value was stored.
   */
  private resolveAcquirerName(rawAcquirerName: any): string {
    const raw = String(rawAcquirerName ?? '').trim();
    if (!raw) { return '-'; }
    const match = this.acquirers.find(a =>
      String(a.name ?? '').trim().toUpperCase() === raw.toUpperCase() ||
      String(a.code ?? '').trim().toUpperCase() === raw.toUpperCase(),
    );
    return match?.name ? String(match.name).trim() : raw;
  }

  private binColumns(bin: any): Record<string, any> {
    // BIN records often carry an empty string (e.g. no description), which would render as a
    // blank cell — show the same "-" as a missing value.
    const nullDash = (v: any) => (v === null || v === undefined || String(v).trim() === "" ? "-" : v);
    return {
      binFrom: nullDash(bin?.from),
      binTo: nullDash(bin?.to),
      binStatus: nullDash(bin?.status),
      cardType: nullDash(bin?.cardType),
      scheme: nullDash(bin?.scheme),
      type: nullDash(bin?.type),
      binDescription: nullDash(bin?.description),
    };
  }

  private updatePaginationTotal(res: any, resetPage: boolean): void {
    const apiTotal = res.data?.totalCount || res.data?.total || res.totalCount ||
      res.total || res.pagination?.totalItems || res.data?.pagination?.totalItems;

    if (apiTotal && apiTotal > 0) {
      this.paginator.total = apiTotal;
    } else if (resetPage || this.paginator.total === 0) {
      this.paginator.total = this.estimatePaginationTotal();
    }
  }

  private estimatePaginationTotal(): number {
    if (this.items.length === this.paginator.pageSize) {
      return (this.paginator.page * this.paginator.pageSize) + 1;
    }
    return ((this.paginator.page - 1) * this.paginator.pageSize) + this.items.length;
  }

  resetFilters() {
    this.clearAllFiltersCommon();

    const timeout = setTimeout(() => {
      this.commitFilters();
      this.filterdata(true);
      // Restart polling after reset operation completes
      this.schedulePollingRestart();
    }, 100);
    this.activeTimeouts.push(timeout);
  }

  selectedRuleId: number | null = null;
  selectedRuleData: any = null;

  isEditModalOpen = false;

  onEditRule(event: any): void {
    this.selectedRuleId = event.row.id as number;
    this.selectedRuleData = event.row;

    this.fetchCompleteTransactionData(event.row.id);
  }

  fetchCompleteTransactionData(id: string): void {
    const endpoint = `${this.API_URL}/base/find/data/byid`;
    const body = { id, model: "order_model" };
    this.ApiService.post(endpoint, body).subscribe({
      next: (response: any) => {
        // Update with complete data from API
        this.selectedRuleData = response.data || response;
        this.isEditModalOpen = true;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching complete transaction data:", err);
      },
    });
  }

  onCloseModal(): void {
    this.isEditModalOpen = false;
    this.selectedRuleData = null;
    this.selectedRuleId = null;
  }
  // Handle status change or refund from transaction view
  onTransactionSave(): void {
    // Refresh table after a status change or refund
    this.filterdata(true);
  }
}
