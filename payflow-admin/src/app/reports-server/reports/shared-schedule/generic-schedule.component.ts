/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef, computed, input, output } from '@angular/core';
import { Subject, Subscription, takeUntil, of } from 'rxjs';
import { first, catchError } from 'rxjs/operators';

import {
  ActionOption, FilterList, FilterValue, PfFilterFieldComponent, PfFilterPillComponent, PfPaginationComponent, PfTableComponent, TableColumn, TableRow, injectPhone,
} from '../../../ui/data';
import { PfCheckboxComponent, PfInputComponent, PfSearchBarComponent, PfSelectComponent, PfSelectOption } from '../../../ui/forms';
import { PfIconComponent } from '../../../ui/icon/icon.component';
import {
  ConfirmationConfig, PfButtonComponent, PfConfirmationDialogComponent, PfModalComponent, PfSpinnerComponent, PfToastComponent,
} from '../../../ui/layout';
import { LogsComponent } from '../funnel-report/schedule/logs-funnel/logs.component';
import { DEFAULT_SCHEDULE_TIMEZONE, dailyText, recipientLines, timezoneNote } from './schedule-times';
import { ReportsApiService } from '../../services/reports-api.service';
import { ReportTemplate, ReportTemplateService } from '../../services/report-template.service';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

interface ScheduleForm {
  _id?: string;
  scheduleId?: string;       // ← string SCH-xxx from the DB
  merchant_id: string;
  /** Every merchant the schedule covers (several-merchant schedules). Empty = all merchants. */
  merchant_ids?: string[];
  merchant_name: string;
  mid: string;
  curr_code?: string;
  emailTemplateCode?: string;
  status?: 'active' | 'paused';
  reportType?: string;
  name?: string;
  frequency?: any;
  recipients?: { emailIds: string[] };
  docFormat?: { pdf: boolean; csv: boolean; excel: boolean };
  filters?: any;
}

/** Merchant names listed in a table cell or schedule name before "+N more". */
const MAX_MERCHANT_NAMES = 3;
const DEFAULT_DAILY_CRON = '0 0 * * *';
const DEFAULT_TIMEZONE = DEFAULT_SCHEDULE_TIMEZONE;
const STATUS_COLUMN: TableColumn = { key: 'status', label: 'Status', type: 'badge', badgeMapping: { colors: { active: 'active', paused: 'inactive' } } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Allowed range per cron field: minute, hour, day of month, month, day of week. */
const CRON_FIELD_RANGES: ReadonlyArray<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

interface Merchant { _id: string; name: string; mid?: string; }

@Component({
  selector: 'app-generic-schedule',
  standalone: true,
  imports: [
    PfButtonComponent, PfCheckboxComponent, PfConfirmationDialogComponent, PfFilterFieldComponent, PfFilterPillComponent, PfIconComponent,
    PfInputComponent, PfModalComponent, PfPaginationComponent, PfSearchBarComponent, PfSelectComponent, PfSpinnerComponent, PfTableComponent,
    PfToastComponent, LogsComponent,
  ],
  templateUrl: './generic-schedule.component.html',
  styleUrls: ['./generic-schedule.component.scss']
})
export class GenericScheduleComponent implements OnInit, OnDestroy {
  /** The reportType this scheduler manages — e.g. 'transactions' */
  readonly reportType = input<string>('');
  /** Human-readable label for headings/toasts — e.g. 'Transactions Report' */
  readonly reportLabel = input<string>('Report');
  /** Whether to show the currency filter (not all reports need it) */
  readonly showCurrency = input<boolean>(true);
  /** Force schedule output to PDF only */
  readonly pdfOnly = input<boolean>(false);
  /** Force schedule output to CSV only */
  readonly csvOnly = input<boolean>(false);
  /** Offer CSV and PDF only (Excel disabled) */
  readonly csvPdfOnly = input<boolean>(false);
  /** Force schedule output to Excel only */
  readonly excelOnly = input<boolean>(false);
  /** Whether this report needs a merchant selection in the schedule form */
  readonly requireMerchant = input<boolean>(true);
  /**
   * Report Config report type whose templates can be picked on the schedule (e.g. 'payment-transactions').
   * Empty = this report has no templates and the Templates field is hidden.
   */
  readonly templateReportType = input<string>('');
  /** Format ticked on a new schedule (the others stay available unless the report is locked to one). */
  readonly defaultFormat = input<'csv' | 'pdf' | 'excel'>('csv');
  /** Pick several merchants (or none = all merchants) instead of exactly one. */
  readonly multiMerchant = input<boolean>(false);
  /**
   * Editor-only mode, for editing a schedule from another screen (Schedule Reports > All): only the
   * edit modal renders, for the schedule in `editScheduleId`, and the host is told when it is done.
   */
  readonly editorOnly = input<boolean>(false);
  /** In editor-only mode: the _id of the schedule to edit. */
  readonly editScheduleId = input<string>('');

  /** Editor-only mode: the schedule was saved. */
  readonly editSaved = output<void>();
  /** Editor-only mode: the edit modal closed (after saving or cancelling). */
  readonly editClosed = output<void>();
  /** Editor-only mode: the schedule could not be opened for editing; carries the message to show. */
  readonly editFailed = output<string>();

  private readonly reportsApiService = inject(ReportsApiService);
  private readonly apiService        = inject(ApiService);
  private readonly templateService   = inject(ReportTemplateService);
  private readonly cdr               = inject(ChangeDetectorRef);
  private readonly destroy$          = new Subject<void>();

  API_URL = environment.apiUrl;

  // Editor-only mode: the schedule is fetched, then its edit modal opens once the lookups the form
  // pre-fills from (merchants, email templates, report templates) have loaded.
  private pendingEdit: ScheduleForm | null = null;
  private merchantsReady = false;
  private emailTemplatesReady = false;
  private reportTemplatesReady = false;

  isLoading = false;
  isSaving  = false;
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' = 'success';

  merchants: Merchant[] = [];

  selectedMerchantOption: PfSelectOption | null = null;
  // Several-merchant mode: the ids are the source of truth, so a saved selection survives until the
  // merchant list has loaded.
  selectedMerchantOptions: PfSelectOption[] = [];
  private selectedMerchantIds: string[] = [];
  selectedStatusOption:   PfSelectOption | null = null;
  selectedCurrencyOption: PfSelectOption | null = null;
  selectedEmailTemplateOption: PfSelectOption | null = null;

  readonly currencyOptions: PfSelectOption[] = [
    { id: '', itemName: 'All Currencies' },
    { id: 'AED', itemName: 'AED' }, { id: 'INR', itemName: 'INR' },
    { id: 'USD', itemName: 'USD' }, { id: 'BHD', itemName: 'BHD' },
    { id: 'KWD', itemName: 'KWD' }, { id: 'OMR', itemName: 'OMR' },
    { id: 'QAR', itemName: 'QAR' }, { id: 'SAR', itemName: 'SAR' },
  ];
  emailTemplateOptions: PfSelectOption[] = [];

  // Report Config templates (column sets and summaries) a schedule can send, one sheet each.
  // The codes are the source of truth: they survive until the options have loaded, and anything
  // no longer available is dropped on save.
  templateOptions: PfSelectOption[] = [];
  selectedTemplateOptions: PfSelectOption[] = [];
  private selectedTemplateCodes: string[] = [];
  private templatesLoaded = false;
  private readonly templateNames = new Map<string, string>();

  get merchantOptions(): PfSelectOption[] {
    return [
      { id: '', itemName: 'All Merchants' },
      ...this.merchants.map(m => ({ id: m._id, itemName: m.name || m.mid || m._id }))
    ];
  }
  /** Options for the several-merchant select: no "All Merchants" entry, an empty selection means all. */
  get multiMerchantOptions(): PfSelectOption[] {
    return this.merchants.map(m => ({ id: m._id, itemName: m.name || m.mid || m._id }));
  }
  get statusOptions(): PfSelectOption[] {
    return [{ id: 'active', itemName: 'Active' }, { id: 'paused', itemName: 'Paused' }];
  }

  // Weekly / Monthly selection
  private readonly DAY_CRON_MAP: Record<string, string> = { 'sunday':'0', 'monday':'1', 'tuesday':'2', 'wednesday':'3', 'thursday':'4', 'friday':'5', 'saturday':'6' };

  readonly weeklyDayOptions: PfSelectOption[] = [
    { id: 'Sunday',    itemName: 'Sunday' },
    { id: 'Monday',    itemName: 'Monday' },
    { id: 'Tuesday',   itemName: 'Tuesday' },
    { id: 'Wednesday', itemName: 'Wednesday' },
    { id: 'Thursday',  itemName: 'Thursday' },
    { id: 'Friday',    itemName: 'Friday' },
    { id: 'Saturday',  itemName: 'Saturday' }
  ];
  selectedWeeklyDayOption: PfSelectOption | null = null;
  monthlyDate: number = 1;

  weeklyTime = '08:00';
  monthlyTime = '08:00';
  /** The Daily cron. Kept apart from weekly/monthly so toggling those never overwrites it. */
  dailyCron = DEFAULT_DAILY_CRON;

  /** Schedule times are interpreted in this timezone (the scheduler's default). */
  readonly timezone = DEFAULT_TIMEZONE;

  /** Parse a 'HH:mm' time string into { hour, minute }. Midnight stays hour 0. */
  private parseTime(time: string): { hour: number; minute: number } {
    const value = this.isValidTime(time) ? time : '08:00';
    const [hour, minute] = value.split(':').map(Number);
    return { hour, minute };
  }

  get weeklyCronHint(): string {
    const dayKey = (this.selectedWeeklyDayOption?.id || 'Monday').toLowerCase();
    const t = this.parseTime(this.weeklyTime);
    return `${t.minute} ${t.hour} * * ${this.DAY_CRON_MAP[dayKey] || '1'}`;
  }

  get monthlyCronHint(): string {
    const t = this.parseTime(this.monthlyTime);
    return `${t.minute} ${t.hour} ${this.monthlyDate || 1} * *`;
  }

  // Filter bar
  filterMerchantOption: PfSelectOption | null = null;
  filterMerchantOptions: PfSelectOption[] = [];
  /** What the merchant pill offers while it is open. */
  merchantField: FilterList | null = null;
  searchQuery = '';
  selectedMerchantFilter = '';

  // Paginated table
  paginator = { page: 1, pageSize: 10, total: 0 };
  items: ScheduleForm[] = [];
  loadFailed = false;
  isDeleting = false;
  private listSub: Subscription | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Delete
  showDeleteDialog   = false;
  deleteDialogConfig: ConfirmationConfig = {};
  private pendingDelete: ScheduleForm | null = null;

  // Add/Edit modal
  showModal     = false;
  isEditMode    = false;
  form: ScheduleForm = this.emptyForm();
  emailInput    = '';
  cronExpressionError = '';

  // Logs modal
  showLogsModal    = false;
  logsConfigId     = '';
  logsMerchantName = '';

  // ── Lifecycle ────────────────────────────────────────────────────────────
  ngOnInit(): void {
    this.applyReportConstraints();
    this.reportTemplatesReady = !this.usesTemplates;
    this.loadMerchants();
    this.loadEmailTemplates();
    this.loadReportTemplates();
    if (this.editorOnly()) {
      this.loadScheduleToEdit(this.editScheduleId());
    } else {
      this.loadConfigs();
    }
  }

  ngOnDestroy(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.listSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ── Editor-only mode ──────────────────────────────────────────────────────
  private loadScheduleToEdit(id: string): void {
    if (!id) {
      this.editFailed.emit('Could not open that schedule for editing');
      return;
    }
    this.isLoading = true;
    this.reportsApiService.getScheduleById(id)
      .pipe(first(), takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe((res: { data?: Record<string, unknown> } | null) => {
        const schedule = res?.data;
        if (!schedule || schedule['reportType'] !== this.reportType()) {
          this.isLoading = false;
          this.editFailed.emit('Could not open that schedule for editing');
          return;
        }
        this.pendingEdit = this.normalizeItem(schedule);
        this.openPendingEditWhenReady();
      });
  }

  /** Opens the requested schedule's edit modal once every lookup the form pre-fills from has loaded. */
  private openPendingEditWhenReady(): void {
    if (!this.pendingEdit || !this.merchantsReady || !this.emailTemplatesReady || !this.reportTemplatesReady) return;
    const schedule = this.pendingEdit;
    this.pendingEdit = null;
    this.isLoading = false;
    this.openEdit(schedule);
  }

  /** The add/edit modal opened or closed (Cancel, the close button, or the backdrop). */
  onModalOpenChange(open: boolean): void {
    this.showModal = open;
    if (!open && this.editorOnly()) this.editClosed.emit();
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  private emptyForm(): ScheduleForm {
    return {
      merchant_id: '', merchant_name: '', mid: '', status: 'active',
      reportType: this.reportType(), name: '', curr_code: '',
      frequency: {
        type: 'daily', cronExpression: DEFAULT_DAILY_CRON, timezone: DEFAULT_TIMEZONE,
        daily: { enabled: true }, weekly: { day: 'Monday', time: '08:00', enabled: false }, monthly: { date: 1, time: '08:00', enabled: false }
      },
      recipients: { emailIds: [] },
      docFormat: this.defaultDocFormat()
    };
  }

  private applyReportConstraints(): void {
    if (this.pdfOnly()) {
      this.form.docFormat = { pdf: true, csv: false, excel: false };
    } else if (this.csvOnly()) {
      this.form.docFormat = { pdf: false, csv: true, excel: false };
    } else if (this.csvPdfOnly()) {
      // Keep the saved CSV / PDF choice (this also runs when opening Edit); only Excel is unsupported.
      this.form.docFormat = { pdf: true, csv: true, ...this.form.docFormat, excel: false };
    } else if (this.excelOnly()) {
      this.form.docFormat = { pdf: false, csv: false, excel: true };
    }

    if (!this.requireMerchant()) {
      this.form.merchant_id = '';
      this.form.merchant_name = this.reportLabel();
      this.form.mid = '';
      this.selectedMerchantOption = null;
    }
  }

  private defaultDocFormat(): { pdf: boolean; csv: boolean; excel: boolean } {
    if (this.pdfOnly()) return { pdf: true, csv: false, excel: false };
    if (this.csvOnly()) return { pdf: false, csv: true, excel: false };
    if (this.csvPdfOnly()) return { pdf: true, csv: true, excel: false };
    if (this.excelOnly()) return { pdf: false, csv: false, excel: true };
    const format = this.defaultFormat();
    return { pdf: format === 'pdf', csv: format === 'csv', excel: format === 'excel' };
  }

  /** Every format a schedule sends, for the table. */
  formatsLabel(item: ScheduleForm): string {
    const formats = [
      item.docFormat?.csv ? 'CSV' : '',
      item.docFormat?.pdf ? 'PDF' : '',
      item.docFormat?.excel ? 'Excel' : '',
    ].filter(Boolean);
    return formats.length ? formats.join(', ') : 'CSV';
  }

  private normalizeItem(item: any): ScheduleForm {
    return {
      _id:           item._id,
      scheduleId:    item.scheduleId,          // ← the string SCH-xxx field
      merchant_id:   item.filters?.merchant_id   || item.merchant_id   || '',
      merchant_ids:  this.savedMerchantIds(item),
      merchant_name: item.filters?.merchant_name || item.merchant_name || item.name || '',
      mid:           item.filters?.mid            || item.mid           || '',
      status:        item.status,
      reportType:    item.reportType,
      name:          item.name,
      frequency:     item.frequency,
      recipients:    item.recipients,
      docFormat:     item.docFormat,
      curr_code:     item.filters?.curr_code || item.curr_code || '',
      emailTemplateCode: item.emailTemplateCode || undefined,
      filters:       item.filters || {}
    };
  }

  /** Merchants a saved schedule covers: its list, else its single (older) merchant. */
  private savedMerchantIds(item: any): string[] {
    const list = item.filters?.merchant_ids;
    if (Array.isArray(list)) return list.map(String);
    const single = item.filters?.merchant_id || item.merchant_id;
    return single ? [String(single)] : [];
  }

  private merchantName(id: string): string {
    const m = this.merchants.find(x => x._id === id);
    return m ? (m.name || m.mid || id) : '';
  }

  /** Names for a merchant list: the first few, then "+N more"; "All Merchants" when empty. */
  private describeMerchants(ids: string[], fallbackName = ''): string {
    if (ids.length === 0) return 'All Merchants';
    const names = ids.map(id => this.merchantName(id)).filter(Boolean);
    if (names.length === 0) return fallbackName || `${ids.length} merchants`;
    const shown = names.slice(0, MAX_MERCHANT_NAMES).join(', ');
    return names.length > MAX_MERCHANT_NAMES ? `${shown} +${names.length - MAX_MERCHANT_NAMES} more` : shown;
  }

  /** What the Merchant column shows for a schedule. */
  merchantCell(item: ScheduleForm): string {
    if (!this.multiMerchant()) return item.merchant_name;
    return this.describeMerchants(item.merchant_ids ?? [], item.merchant_name);
  }

  private syncMerchantSelection(): void {
    this.selectedMerchantOptions = this.selectedMerchantIds
      .map(id => this.multiMerchantOptions.find(o => o.id === id))
      .filter((o): o is PfSelectOption => !!o);
  }

  onMerchantsSelect(selected: PfSelectOption[] | null): void {
    const options = selected || [];
    this.selectedMerchantIds = options.map(o => String(o.id));
    this.selectedMerchantOptions = options;
    this.form.merchant_ids = [...this.selectedMerchantIds];
    this.form.merchant_id = this.selectedMerchantIds.length === 1 ? this.selectedMerchantIds[0] : '';
    this.form.merchant_name = this.describeMerchants(this.selectedMerchantIds);
    const single = this.selectedMerchantIds.length === 1
      ? this.merchants.find(m => m._id === this.selectedMerchantIds[0])
      : undefined;
    this.form.mid = single?.mid || '';
    this.cdr.detectChanges();
  }

  /** Schedule name: the merchants it covers and the report. */
  private scheduleName(): string {
    return this.multiMerchant()
      ? `${this.describeMerchants(this.selectedMerchantIds)} - ${this.reportLabel()}`
      : `${this.form.merchant_name} - ${this.reportLabel()}`;
  }

  // ── Data loading ──────────────────────────────────────────────────────────
  loadMerchants(): void {
    this.apiService.post(`${this.API_URL}/base/list`, { model: 'merchant', fields: ['mid','name'] })
      .pipe(first(), catchError(() => of(null)), takeUntil(this.destroy$))
      .subscribe((res: any) => {
        if (!res && this.requireMerchant()) this.notify('Could not load the merchant list', 'warning');
        this.merchants = res?.data?.items ?? res?.items ?? [];
        this.syncMerchantSelection();
        this.rebuildFilterOptions();
        this.merchantsReady = true;
        this.cdr.detectChanges();
        this.openPendingEditWhenReady();
      });
  }

  loadConfigs(): void {
    this.isLoading = true;
    this.loadFailed = false;
    const payload: Record<string, unknown> = { reportType: this.reportType(), page: this.paginator.page, limit: this.paginator.pageSize };
    if (this.selectedMerchantFilter) payload['merchant_id'] = this.selectedMerchantFilter;

    // A newer filter / page replaces the request in flight, so a slow older response can't overwrite it.
    this.listSub?.unsubscribe();
    this.listSub = this.reportsApiService.filterSchedules(payload)
      .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe((res: any) => {
        this.isLoading = false;
        if (!res) {
          this.loadFailed = true;
          this.items = [];
          this.paginator.total = 0;
          this.notify('Could not load the schedules. Please try again.', 'error');
          this.cdr.detectChanges();
          return;
        }
        const data = res?.data || res;
        this.items = (data?.items ?? []).map((i: any) => this.normalizeItem(i));
        this.paginator.total = data?.total ?? 0;
        this.cdr.detectChanges();
      });
  }

  loadEmailTemplates(): void {
    this.apiService.get(`${this.API_URL}/reports/schedule/email-templates`)
      .pipe(first(), catchError(() => of(null)), takeUntil(this.destroy$))
      .subscribe((res: any) => {
        if (!res) this.notify('Could not load the email templates', 'warning');
        const list = res?.data ?? [];
        this.emailTemplateOptions = (Array.isArray(list) ? list : []).map((t: any) => ({ id: t.tmp_code, itemName: t.tmp_code }));
        this.emailTemplatesReady = true;
        this.cdr.detectChanges();
        this.openPendingEditWhenReady();
      });
  }

  get usesTemplates(): boolean { return !!this.templateReportType(); }

  /**
   * The report's active Report Config templates. Report sections are on-screen only (a schedule
   * sends a file), so only column sets and summaries are offered.
   */
  loadReportTemplates(): void {
    if (!this.usesTemplates) return;
    this.templateService.list(this.templateReportType(), 'active')
      .pipe(first(), takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe((templates: ReportTemplate[] | null) => {
        if (!templates) {
          this.notify('Could not load the report templates', 'warning');
          // Don't leave a pending edit waiting on templates that failed to load.
          this.reportTemplatesReady = true;
          this.openPendingEditWhenReady();
          return;
        }
        const sendable = templates.filter(t => t.kind !== 'section');
        const columnSets = sendable.filter(t => t.kind === 'columns');
        const summaries = sendable.filter(t => t.kind === 'summary');
        this.templateOptions = [
          ...columnSets.map(t => ({ id: t.code, itemName: `${t.name} (Column set)` })),
          ...summaries.map(t => ({ id: t.code, itemName: `${t.name} (Summary)` })),
        ];
        this.templateNames.clear();
        sendable.forEach(t => this.templateNames.set(t.code, t.name));
        this.templatesLoaded = true;
        this.syncTemplateSelection();
        this.reportTemplatesReady = true;
        this.cdr.detectChanges();
        this.openPendingEditWhenReady();
      });
  }

  private syncTemplateSelection(): void {
    this.selectedTemplateOptions = this.selectedTemplateCodes
      .map(code => this.templateOptions.find(o => o.id === code))
      .filter((o): o is PfSelectOption => !!o);
  }

  onTemplateSelect(selected: PfSelectOption[] | null): void {
    const options = selected || [];
    this.selectedTemplateCodes = options.map(o => String(o.id));
    this.selectedTemplateOptions = options;
    this.cdr.detectChanges();
  }

  /** Saved templates that were deleted or switched off since: they are removed when the schedule is saved. */
  get unavailableTemplateCodes(): string[] {
    if (!this.templatesLoaded) return [];
    return this.selectedTemplateCodes.filter(code => !this.templateOptions.some(o => o.id === code));
  }

  /** What the Templates column shows for a schedule. */
  templatesLabel(item: ScheduleForm): string {
    const codes: string[] = Array.isArray(item.filters?.templateCodes) ? item.filters.templateCodes : [];
    if (codes.length === 0) return 'All transactions';
    return codes
      .map(code => this.templateNames.get(code) ?? (this.templatesLoaded ? `${code} (unavailable)` : code))
      .join(', ');
  }

  /**
   * Filter options: every merchant (not just those on the current page, which would hide merchants
   * whose schedules are on other pages and shrink to the picked merchant once filtered).
   */
  private rebuildFilterOptions(): void {
    this.filterMerchantOptions = [
      { id: '', itemName: 'All Merchants' },
      ...this.merchants.map(m => ({ id: m._id, itemName: m.name || m.mid || m._id })),
    ];
  }

  // ── Table ─────────────────────────────────────────────────────────────────
  private readonly phone = injectPhone();

  /**
   * Five columns, so that all of them fit beside the row's actions on a desktop: what belongs together shares
   * a cell, the second value under the first with its own name. Set widths keep it so for long names and lists
   * of addresses, which are cut and have a tooltip. On a phone each value stands by itself.
   */
  readonly columns = computed<TableColumn[]>(() => (this.phone() ? this.phoneColumns() : [
    { key: 'merchant', label: 'Merchant', descp_key: 'midNote', width: '300px', sticky: true },
    { ...STATUS_COLUMN, width: '100px' },
    { key: 'frequencyFirst', label: 'Frequency', descp_key: 'frequencyRest', width: '250px' },
    { key: 'recipientFirst', label: 'Recipient email', descp_key: 'recipientRest', width: '215px' },
    this.templateReportType()
      ? { key: 'templates', label: 'Templates', descp_key: 'report', width: '190px' }
      : { key: 'report', label: 'Report type', width: '190px', ...(this.showCurrency() ? { descp_key: 'currencyNote' } : {}) },
  ]));

  private phoneColumns(): TableColumn[] {
    return [
      { key: 'merchant', label: 'Merchant', card: 'title' },
      STATUS_COLUMN,
      { key: 'mid', label: 'MID', card: 'detail' },
      { key: 'recipients', label: 'Recipient email', card: 'detail' },
      ...(this.showCurrency() ? [{ key: 'currency', label: 'Currency', card: 'detail' } as TableColumn] : []),
      { key: 'report', label: 'Report type', card: 'detail' },
      ...(this.templateReportType() ? [{ key: 'templates', label: 'Templates', card: 'detail' } as TableColumn] : []),
      { key: 'frequency', label: 'Frequency', card: 'summary' },
      { key: 'formats', label: 'Format', card: 'summary' },
    ];
  }

  readonly rowActions: ActionOption[] = [
    { label: 'Edit', icon: 'edit' },
    { label: 'View logs', icon: 'activity' },
    { label: 'Delete', icon: 'trash' },
  ];

  get tableRows(): TableRow[] {
    return this.filteredItems.map(item => {
      const recipients = recipientLines(item.recipients?.emailIds);
      const frequency = this.frequencyParts(item);
      const formats = this.formatsLabel(item);
      const zone = timezoneNote(item.frequency?.timezone);
      return {
        id: item._id ?? '',
        merchant: this.merchantCell(item),
        mid: item.mid,
        midNote: item.mid ? `MID ${item.mid}` : '',
        recipients: item.recipients?.emailIds?.join(', '),
        recipientFirst: recipients.first,
        recipientRest: recipients.rest,
        currency: item.curr_code || 'All',
        currencyNote: item.curr_code ? `Currency ${item.curr_code}` : 'All currencies',
        report: this.reportLabel(),
        templates: this.templatesLabel(item),
        frequency: [frequency.join(', '), zone].filter(Boolean).join(' · '),
        frequencyFirst: frequency.slice(0, 2).join(', '),
        // The timezone first, because it changes what the times mean and a long line is cut
        frequencyRest: [zone, frequency[2] ? `${frequency[2]} · ${formats}` : `Format ${formats}`].filter(Boolean).join(' · '),
        formats,
        status: item.status,
        source: item,
      };
    });
  }

  private get searchMisses(): boolean {
    return !!this.searchQuery.trim() && this.items.length > 0;
  }

  get emptyMessage(): string {
    if (this.loadFailed) return 'Could not load the schedules';
    return this.searchMisses ? `No schedules on this page match "${this.searchQuery.trim()}"` : 'No schedules found';
  }

  get emptyHint(): string {
    if (this.loadFailed) return '';
    return this.searchMisses ? 'The search looks at this page only.' : 'Choose Add schedule to create one.';
  }

  onAction(event: { option: ActionOption; row: TableRow }): void {
    const item = event.row['source'] as ScheduleForm;
    switch (event.option.label) {
      case 'Edit': this.openEdit(item); break;
      case 'View logs': this.openLogs(item); break;
      case 'Delete': this.deleteConfig(item); break;
    }
  }

  /** Every enabled frequency with its time, e.g. "Daily 00:00" and "Weekly Mon 08:00"; at least one entry. */
  private frequencyParts(item: ScheduleForm): string[] {
    const f = item.frequency;
    const parts: string[] = [];
    if (f?.daily?.enabled) parts.push(dailyText(f.cronExpression || DEFAULT_DAILY_CRON));
    if (f?.weekly?.enabled) parts.push(`Weekly ${String(f.weekly.day || 'Monday').slice(0, 3)} ${f.weekly.time || '08:00'}`);
    if (f?.monthly?.enabled) parts.push(`Monthly day ${f.monthly.date || 1} ${f.monthly.time || '08:00'}`);
    if (parts.length) return parts;
    return [f?.type ? f.type.charAt(0).toUpperCase() + f.type.slice(1) : '—'];
  }

  // ── Filter bar ────────────────────────────────────────────────────────────
  onFilterMerchantSelect(val: PfSelectOption | string): void {
    const id = typeof val === 'string' ? val : val?.id as string;
    if ((id || '') === this.selectedMerchantFilter) return;
    this.selectedMerchantFilter = id || '';
    this.filterMerchantOption = id ? (this.filterMerchantOptions.find(o => o.id === id) ?? null) : null;
    this.paginator.page = 1;
    this.loadConfigs();
  }

  onFilterMerchantPicked(value: FilterValue): void {
    this.onFilterMerchantSelect(String((value as PfSelectOption | null)?.id ?? ''));
  }

  resetFilters(): void {
    this.searchQuery = ''; this.selectedMerchantFilter = '';
    this.filterMerchantOption = null; this.paginator.page = 1;
    this.loadConfigs();
  }

  get filteredItems(): ScheduleForm[] {
    if (!this.searchQuery.trim()) return this.items;
    const q = this.searchQuery.toLowerCase();
    return this.items.filter(i =>
      this.merchantCell(i)?.toLowerCase().includes(q) ||
      i.merchant_name?.toLowerCase().includes(q) ||
      i.name?.toLowerCase().includes(q) ||
      i.mid?.toLowerCase().includes(q) ||
      i.recipients?.emailIds?.some(e => e.toLowerCase().includes(q))
    );
  }

  // ── CRUD ──────────────────────────────────────────────────────────────────
  openAdd(): void {
    this.form = this.emptyForm();
    this.form.reportType = this.reportType();
    this.applyReportConstraints();
    this.selectedMerchantOption = null;
    this.selectedMerchantIds = [];
    this.syncMerchantSelection();
    if (this.multiMerchant()) this.onMerchantsSelect([]);
    this.selectedStatusOption   = { id: 'active', itemName: 'Active' };
    this.selectedCurrencyOption = { id: '', itemName: 'All Currencies' };
    this.selectedEmailTemplateOption = null;
    this.selectedWeeklyDayOption = { id: 'Monday', itemName: 'Monday' };
    this.weeklyTime = '08:00';
    this.monthlyTime = '08:00';
    this.monthlyDate = 1;
    this.dailyCron = DEFAULT_DAILY_CRON;
    this.selectedTemplateCodes = [];
    this.syncTemplateSelection();
    this.emailInput = ''; this.cronExpressionError = '';
    this.isEditMode = false; this.showModal = true;
    this.cdr.detectChanges();
  }

  openEdit(config: ScheduleForm): void {
    // Deep copies: the form must not share objects with the table row, or toggling a frequency or
    // format (then Cancel) would change the row without saving.
    const savedFreq = config.frequency
      ? structuredClone(config.frequency)
      : { type: 'daily', cronExpression: DEFAULT_DAILY_CRON, daily: { enabled: true }, weekly: { day: 'Monday', enabled: false }, monthly: { date: 1, enabled: false } };
    savedFreq.daily ??= { enabled: false };
    savedFreq.weekly ??= { day: 'Monday', enabled: false };
    savedFreq.monthly ??= { date: 1, enabled: false };
    // Older schedules with no toggles ran their single cron daily.
    if (!savedFreq.daily.enabled && !savedFreq.weekly.enabled && !savedFreq.monthly.enabled) savedFreq.daily.enabled = true;
    this.form = {
      ...config,
      recipients: { emailIds: [...(config.recipients?.emailIds || [])] },
      frequency: savedFreq,
      docFormat: config.docFormat ? { ...config.docFormat } : { pdf: false, csv: true, excel: false },
      filters: structuredClone(config.filters || {}),
      merchant_ids: [...(config.merchant_ids ?? [])],
    };
    // Only a Daily schedule's cronExpression is a daily cron; otherwise it mirrors weekly/monthly.
    this.dailyCron = savedFreq.daily.enabled && savedFreq.cronExpression ? savedFreq.cronExpression : DEFAULT_DAILY_CRON;
    this.applyReportConstraints();
    // Restore weekly day & time
    const savedDay = (savedFreq.weekly as any)?.day || 'Monday';
    this.selectedWeeklyDayOption = this.weeklyDayOptions.find(o => o.id === savedDay) ?? { id: 'Monday', itemName: 'Monday' };
    const savedWeeklyTime = (savedFreq.weekly as any)?.time || '08:00';
    this.weeklyTime = this.isValidTime(savedWeeklyTime) ? savedWeeklyTime : '08:00';
    // Restore monthly date & time
    this.monthlyDate = (savedFreq.monthly as any)?.date || 1;
    const savedMonthlyTime = (savedFreq.monthly as any)?.time || '08:00';
    this.monthlyTime = this.isValidTime(savedMonthlyTime) ? savedMonthlyTime : '08:00';
    // Restore merchant, status, currency, email template
    const m = this.merchants.find(m => m._id === config.merchant_id);
    // The merchant can't be changed in edit mode, so show the saved name even when the merchant
    // list hasn't loaded (or no longer lists it) rather than an empty, disabled select.
    this.selectedMerchantOption = m
      ? { id: m._id, itemName: m.name || m.mid || '' }
      : config.merchant_id
        ? { id: config.merchant_id, itemName: config.merchant_name || config.mid || config.merchant_id }
        : (config.merchant_name ? { id: '', itemName: 'All Merchants' } : null);
    this.selectedMerchantIds = config.merchant_ids ?? [];
    this.syncMerchantSelection();
    this.selectedStatusOption   = config.status ? { id: config.status, itemName: config.status === 'active' ? 'Active' : 'Paused' } : null;
    this.selectedCurrencyOption = this.currencyOptions.find(c => c.id === (config.curr_code || '')) ?? { id: '', itemName: 'All Currencies' };
    this.selectedEmailTemplateOption = (config as any).emailTemplateCode
      ? (this.emailTemplateOptions.find(o => o.id === (config as any).emailTemplateCode) ?? { id: (config as any).emailTemplateCode, itemName: (config as any).emailTemplateCode })
      : null;
    if ((config as any).emailTemplateCode) (this.form as any).emailTemplateCode = (config as any).emailTemplateCode;
    const savedTemplates = config.filters?.templateCodes;
    this.selectedTemplateCodes = Array.isArray(savedTemplates) ? savedTemplates.map(String) : [];
    this.syncTemplateSelection();
    this.emailInput = ''; this.cronExpressionError = '';
    this.isEditMode = true; this.showModal = true;
    this.cdr.detectChanges();
  }

  closeModal(): void { this.onModalOpenChange(false); }

  onMerchantSelect(val: PfSelectOption | string): void {
    const id = typeof val === 'string' ? val : val?.id as string;
    if (!id) {
      this.form.merchant_id = '';
      this.form.merchant_name = 'All Merchants';
      this.form.mid = '';
      this.selectedMerchantOption = { id: '', itemName: 'All Merchants' };
      this.cdr.detectChanges();
      return;
    }
    const m  = this.merchants.find(m => m._id === id);
    if (m) {
      this.form.merchant_id   = m._id;
      this.form.merchant_name = m.name || m.mid || '';
      this.form.mid           = m.mid || '';
      this.selectedMerchantOption = { id: m._id, itemName: m.name || m.mid || '' };
      this.cdr.detectChanges();
    }
  }

  onStatusSelect(val: PfSelectOption | string): void {
    const id = typeof val === 'string' ? val : String(val?.id ?? '');
    const option = this.statusOptions.find(o => o.id === id);
    this.form.status = option ? (id as 'active' | 'paused') : undefined;
    this.selectedStatusOption = option ?? null;
    this.cdr.detectChanges();
  }

  onCurrencySelect(val: PfSelectOption | string): void {
    const id = typeof val === 'string' ? val : (val?.id as string) ?? '';
    this.form.curr_code = id;
    this.selectedCurrencyOption = this.currencyOptions.find(c => c.id === id) ?? { id: '', itemName: 'All Currencies' };
    this.cdr.detectChanges();
  }

  onEmailTemplateSelect(val: PfSelectOption | string): void {
    const code = typeof val === 'string' ? val : val?.id as string;
    (this.form as any).emailTemplateCode = code;
    this.selectedEmailTemplateOption = this.emailTemplateOptions.find(o => o.id === code) ?? null;
    this.cdr.detectChanges();
  }

  /** Toggle a frequency option ON or OFF independently */
  toggleFrequency(type: 'daily' | 'weekly' | 'monthly'): void {
    (this.form as any).frequency ??= { type };
    const freq = (this.form as any).frequency;
    if (!freq.daily)   freq.daily   = { enabled: false };
    if (!freq.weekly)  freq.weekly  = { day: 'Monday', enabled: false };
    if (!freq.monthly) freq.monthly = { date: 1, enabled: false };
    // Toggle the clicked type
    if (type === 'daily')   freq.daily.enabled   = !freq.daily.enabled;
    if (type === 'weekly')  freq.weekly.enabled  = !freq.weekly.enabled;
    if (type === 'monthly') freq.monthly.enabled = !freq.monthly.enabled;
    // frequency.type = the first enabled one (for backward compat)
    if (freq.daily.enabled)        freq.type = 'daily';
    else if (freq.weekly.enabled)  freq.type = 'weekly';
    else if (freq.monthly.enabled) freq.type = 'monthly';
    if (type === 'daily') this.cronExpressionError = freq.daily.enabled ? this.validateCron(this.dailyCron) : '';
    this.cdr.detectChanges();
  }

  onWeeklyDaySelect(val: PfSelectOption | string): void {
    const day = typeof val === 'string' ? val : val?.id as string;
    this.selectedWeeklyDayOption = this.weeklyDayOptions.find(o => o.id === day) ?? null;
    if (this.form.frequency?.weekly) {
      this.form.frequency.weekly.day = day || 'Monday';
    }
    this.cdr.detectChanges();
  }

  onWeeklyTimeChange(val: string): void {
    const time = String(val || '').trim();
    this.weeklyTime = time;
    if (this.form.frequency?.weekly) {
      this.form.frequency.weekly.time = time || '08:00';
    }
    this.cdr.detectChanges();
  }

  onMonthlyDateChange(val: string | number): void {
    let d = typeof val === 'number' ? val : parseInt(String(val), 10);
    if (isNaN(d) || d < 1) d = 1;
    if (d > 28) d = 28;
    this.monthlyDate = d;
    if (this.form.frequency?.monthly) {
      this.form.frequency.monthly.date = d;
    }
    this.cdr.detectChanges();
  }

  onMonthlyTimeChange(val: string): void {
    const time = String(val || '').trim();
    this.monthlyTime = time;
    if (this.form.frequency?.monthly) {
      this.form.frequency.monthly.time = time || '08:00';
    }
    this.cdr.detectChanges();
  }

  /**
   * The single cron sent as frequency.cronExpression: the Daily cron when Daily is on (the scheduler
   * runs it as the daily job), otherwise the first enabled weekly/monthly cron (for older readers).
   * The scheduler builds the weekly and monthly jobs from their own day/date and time.
   */
  private primaryCron(): string {
    const f = this.form.frequency;
    if (f?.daily?.enabled) return this.dailyCron.trim();
    if (f?.weekly?.enabled) return this.weeklyCronHint;
    if (f?.monthly?.enabled) return this.monthlyCronHint;
    return DEFAULT_DAILY_CRON;
  }

  onCronExpressionChange(val: string): void {
    this.dailyCron = val;
    this.cronExpressionError = this.validateCron(val);
    this.cdr.detectChanges();
  }

  /** Validates a 5-field cron: characters and each field's numeric range (e.g. "99 99 * * *" fails). */
  private validateCron(v: string | undefined): string {
    const c = (v || '').trim();
    if (!c) return 'Cron is required';
    const parts = c.split(/\s+/);
    if (parts.length !== 5) return 'Cron must have 5 fields: minute hour day month weekday';
    for (let i = 0; i < parts.length; i++) {
      const [min, max] = CRON_FIELD_RANGES[i];
      for (const piece of parts[i].split(',')) {
        const [range, step] = piece.split('/');
        if (step !== undefined && !/^\d+$/.test(step)) return 'Cron has an invalid step';
        if (range === '*') continue;
        const bounds = range.split('-');
        if (bounds.length > 2 || !bounds.every(b => /^\d+$/.test(b))) return 'Cron has invalid characters';
        if (bounds.some(b => Number(b) < min || Number(b) > max)) return `Cron field ${i + 1} must be between ${min} and ${max}`;
      }
    }
    return '';
  }

  private isValidTime(value: string | undefined): boolean {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || '').trim());
  }

  /** Adds the typed address. @returns false when it was invalid (and an error was shown). */
  addEmail(): boolean {
    const e = this.emailInput.trim().toLowerCase();
    if (!e) return true;
    if (!EMAIL_RE.test(e)) { this.notify('Invalid email address', 'error'); return false; }
    if (!this.form.recipients) this.form.recipients = { emailIds: [] };
    const existing = this.form.recipients.emailIds.map(x => x.toLowerCase());
    if (!existing.includes(e)) this.form.recipients.emailIds = [...this.form.recipients.emailIds, e];
    this.emailInput = '';
    this.cdr.detectChanges();
    return true;
  }

  removeEmail(e: string): void {
    if (this.form.recipients) this.form.recipients.emailIds = this.form.recipients.emailIds.filter(x => x !== e);
  }

  onEmailKeydown(ev: KeyboardEvent): void { if (ev.key === 'Enter') { ev.preventDefault(); this.addEmail(); } }

  save(): void {
    if (this.isSaving) return;
    this.applyReportConstraints();
    const requireMerchant = this.requireMerchant();
    // An address typed but not yet added counts (instead of being silently dropped).
    if (this.emailInput.trim() && !this.addEmail()) return;
    if (requireMerchant && !this.multiMerchant() && !this.form.merchant_id && this.form.merchant_name !== 'All Merchants') { this.notify('Please select a merchant', 'error'); return; }
    if (!this.form.status)       { this.notify('Please select a status', 'error'); return; }
    if (!this.form.recipients?.emailIds?.length) { this.notify('At least one recipient email is required', 'error'); return; }
    const freq = this.form.frequency;
    const hasFreq = freq?.daily?.enabled || freq?.weekly?.enabled || freq?.monthly?.enabled;
    if (!hasFreq) { this.notify('Please select at least one frequency', 'error'); return; }
    if (freq?.daily?.enabled) {
      this.cronExpressionError = this.validateCron(this.dailyCron);
      if (this.cronExpressionError) { this.notify(`Daily: ${this.cronExpressionError}`, 'error'); return; }
    } else {
      this.cronExpressionError = '';
    }
    if (freq?.weekly?.enabled && !this.isValidTime(this.weeklyTime)) { this.notify('Weekly time must be in 24 hour HH:mm format', 'error'); return; }
    if (freq?.monthly?.enabled && !this.isValidTime(this.monthlyTime)) { this.notify('Monthly time must be in 24 hour HH:mm format', 'error'); return; }
    if (!this.form.docFormat?.csv && !this.form.docFormat?.pdf && !this.form.docFormat?.excel) { this.notify('Please select at least one document format', 'error'); return; }

    this.isSaving = true;
    if (freq?.weekly) {
      freq.weekly.time = this.weeklyTime || '08:00';
      freq.weekly.day = String(this.selectedWeeklyDayOption?.id || freq.weekly.day || 'Monday');
    }
    if (freq?.monthly) {
      freq.monthly.time = this.monthlyTime || '08:00';
      freq.monthly.date = this.monthlyDate || 1;
    }
    const docFormat = this.pdfOnly()
      ? { pdf: true, csv: false, excel: false }
      : this.csvOnly()
        ? { pdf: false, csv: true, excel: false }
        : this.csvPdfOnly()
          ? { ...this.form.docFormat!, excel: false }
        : this.excelOnly()
          ? { pdf: false, csv: false, excel: true }
          : this.form.docFormat;
    const payload: any = {
      reportType:    this.reportType(),
      name:          requireMerchant ? this.scheduleName() : `${this.reportLabel()} Schedule`,
      frequency:     { ...freq, cronExpression: this.primaryCron(), timezone: freq?.timezone || this.timezone },
      recipients:    this.form.recipients,
      docFormat,
      status:        this.form.status,
      filters: {
        merchant_id:   requireMerchant ? this.form.merchant_id : '',
        // Several-merchant schedules: the ids drive the report; empty = every merchant.
        ...(this.multiMerchant() ? { merchant_ids: [...this.selectedMerchantIds] } : {}),
        merchant_name: requireMerchant
          ? (this.multiMerchant() ? this.describeMerchants(this.selectedMerchantIds, this.form.merchant_name) : this.form.merchant_name)
          : this.reportLabel(),
        mid:           requireMerchant ? this.form.mid : '',
        curr_code:     this.form.curr_code || '',
        // Report Config templates to send, one sheet each; none = the full transactions export.
        ...(this.usesTemplates ? { templateCodes: this.cleanTemplateCodes() } : {})
      }
    };
    if ((this.form as any).emailTemplateCode) payload.emailTemplateCode = (this.form as any).emailTemplateCode;

    const req$ = this.isEditMode
      ? this.reportsApiService.updateSchedule(this.form._id!, payload)
      : this.reportsApiService.createSchedule(payload);

    req$.pipe(takeUntil(this.destroy$), catchError(err => {
      this.isSaving = false;
      this.notify(err?.error?.message || 'Failed to save the schedule', 'error');
      return of(null);
    })).subscribe((res: any) => {
      this.isSaving = false;
      if (!res) return;
      if (this.editorOnly()) {
        // The host shows the confirmation and refreshes its own list.
        this.editSaved.emit();
        this.onModalOpenChange(false);
        this.cdr.detectChanges();
        return;
      }
      this.showModal = false;
      this.notify(this.isEditMode ? 'Schedule updated successfully' : 'Schedule created successfully', 'success');
      if (!this.isEditMode) this.paginator.page = 1; // newest first: show the schedule just created
      this.loadConfigs();
    });
  }

  /** The picked template codes, without any that were removed or switched off since they were saved. */
  private cleanTemplateCodes(): string[] {
    if (!this.templatesLoaded) return [...this.selectedTemplateCodes];
    return this.selectedTemplateCodes.filter(code => this.templateOptions.some(o => o.id === code));
  }

  deleteConfig(config: ScheduleForm): void {
    this.pendingDelete = config;
    this.deleteDialogConfig = {
      title: 'Delete this schedule?',
      message: `Are you sure you want to delete the schedule for "${config.merchant_name || config.name || this.reportLabel()}"? This cannot be undone.`,
      confirmText: 'Delete', cancelText: 'Cancel', type: 'warning', showIcon: true
    };
    this.showDeleteDialog = true; this.cdr.detectChanges();
  }

  onDeleteConfirmed(): void {
    const c = this.pendingDelete;
    if (!c?._id || this.isDeleting) { this.showDeleteDialog = false; return; }
    this.isDeleting = true;
    this.reportsApiService.deleteSchedule(c._id)
      .pipe(takeUntil(this.destroy$), catchError(err => {
        this.notify(err?.error?.message || 'Failed to delete the schedule', 'error');
        return of(null);
      }))
      .subscribe(res => {
        this.isDeleting = false;
        this.showDeleteDialog = false; this.pendingDelete = null;
        if (res !== null) {
          this.notify('Schedule deleted successfully', 'success');
          // Deleting the last row of a page: go back a page instead of showing an empty one.
          if (this.items.length === 1 && this.paginator.page > 1) this.paginator.page--;
          this.loadConfigs();
        }
        this.cdr.detectChanges();
      });
  }

  onDeleteCancelled(): void { this.showDeleteDialog = false; this.pendingDelete = null; }

  // ── Pagination ────────────────────────────────────────────────────────────
  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.loadConfigs();
  }

  // ── Logs ──────────────────────────────────────────────────────────────────
  openLogs(item: ScheduleForm): void {
    // Use the string scheduleId (SCH-xxx) for the logs query, not the MongoDB _id
    this.logsConfigId     = item.scheduleId || item._id || '';
    this.logsMerchantName = item.merchant_name || item.name || this.reportLabel();
    this.showLogsModal    = true;
  }
  closeLogs(): void { this.showLogsModal = false; this.logsConfigId = ''; this.logsMerchantName = ''; }

  onLogsOpenChange(open: boolean): void {
    if (open) this.showLogsModal = true;
    else this.closeLogs();
  }

  // ── Toast ─────────────────────────────────────────────────────────────────
  private notify(msg: string, type: 'success' | 'error' | 'warning'): void {
    this.toastMessage = msg; this.toastType = type; this.showToast = true;
    // One timer: an earlier toast's timer must not hide a newer toast early.
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.showToast = false; this.cdr.detectChanges(); }, 6000);
    // Responses can resolve outside the Angular zone (crypto.subtle decryption): render now.
    this.cdr.detectChanges();
  }
}
