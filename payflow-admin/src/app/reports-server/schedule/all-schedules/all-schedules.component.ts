import { ChangeDetectorRef, Component, OnDestroy, OnInit, computed, inject } from '@angular/core';
import { Subject, forkJoin, of } from 'rxjs';
import { catchError, takeUntil } from 'rxjs/operators';

import {
  ActionOption, FilterList, FilterValue, PfFilterFieldComponent, PfFilterPillComponent, PfPaginationComponent, PfTableComponent, TableColumn, TableRow, injectPhone,
} from '../../../ui/data';
import { PfSearchBarComponent, PfSelectOption } from '../../../ui/forms';
import { PfButtonComponent, PfModalComponent, PfToastComponent } from '../../../ui/layout';
import { LogsComponent } from '../../reports/funnel-report/schedule/logs-funnel/logs.component';
import { GenericScheduleComponent } from '../../reports/shared-schedule/generic-schedule.component';
import { recipientLines } from '../../reports/shared-schedule/schedule-times';
import { ScheduleReportOptions, scheduleReportOptions } from '../../reports/shared-schedule/schedule-report-options';
import { ReportsApiService } from '../../services/reports-api.service';

/** A saved schedule as the list API returns it (only the parts this screen shows). */
interface ScheduleRow {
  _id: string;
  scheduleId?: string;
  reportType: string;
  name?: string;
  status?: 'active' | 'paused';
  frequency?: {
    daily?: { enabled?: boolean };
    weekly?: { enabled?: boolean };
    monthly?: { enabled?: boolean };
    type?: string;
  };
  docFormat?: { pdf?: boolean; csv?: boolean; excel?: boolean };
  recipients?: { emailIds?: string[] };
  filters?: { merchant_name?: string };
  nextScheduledAt?: string;
  lastExecuted?: string;
}

interface ScheduleListResponse {
  data?: { items?: ScheduleRow[]; total?: number } | ScheduleRow[];
}

interface ReportConfigRow {
  reportType: string;
  reportName?: string;
}

/** A table row: the display columns plus the source schedule for action handling. */
interface ScheduleTableRow extends TableRow {
  id: string;
  report: string;
  merchant: string;
  recipients: string;
  recipientFirst: string;
  recipientRest: string;
  frequency: string;
  formats: string;
  formatsNote: string;
  status: string;
  nextRun: string;
  lastRun: string;
  lastRunNote: string;
  source: ScheduleRow;
}

const STATUS_ALL = '';

/** The schedule being edited in place, with its report's form options. */
interface EditingSchedule {
  id: string;
  reportType: string;
  options: Required<ScheduleReportOptions>;
}

/**
 * Schedule Reports > "All": every saved schedule across all report types, in one list.
 * Edit opens the report's own schedule form right here (in editor-only mode, with that report's
 * options). Adding schedules, status changes and deletes stay on the report's own page.
 */
@Component({
  selector: 'app-all-schedules',
  standalone: true,
  imports: [
    PfButtonComponent, PfFilterFieldComponent, PfFilterPillComponent, PfModalComponent, PfPaginationComponent, PfSearchBarComponent,
    PfTableComponent, PfToastComponent, LogsComponent, GenericScheduleComponent,
  ],
  templateUrl: './all-schedules.component.html',
  styleUrls: ['./all-schedules.component.scss'],
})
export class AllSchedulesComponent implements OnInit, OnDestroy {
  private readonly reportsApiService = inject(ReportsApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  readonly statusOptions: PfSelectOption[] = [
    { id: STATUS_ALL, itemName: 'All statuses' },
    { id: 'active', itemName: 'Active' },
    { id: 'paused', itemName: 'Paused' },
  ];
  selectedStatus: PfSelectOption = this.statusOptions[0];
  /** The pill offers the real statuses; "All" is the pill without a choice. */
  readonly statusField: FilterList = { key: 'status', label: 'Status', data: this.statusOptions.filter(o => o.id) };

  searchQuery = '';
  isLoading = false;
  loadFailed = false;
  items: ScheduleRow[] = [];
  paginator = { page: 1, pageSize: 10, total: 0 };

  private readonly phone = injectPhone();

  /** Five columns fit beside the row's actions on a desktop, so related values share a cell and long ones are cut, with a tooltip; on a phone each stands by itself. */
  readonly columns = computed<TableColumn[]>(() => (this.phone() ? this.phoneColumns : [
    { key: 'report', label: 'Report and merchant', descp_key: 'merchant', width: '290px', sticky: true },
    { ...this.phoneColumns[1], width: '100px' },
    { key: 'frequency', label: 'Frequency', descp_key: 'formatsNote', width: '180px' },
    { key: 'recipientFirst', label: 'Recipient email', descp_key: 'recipientRest', width: '215px' },
    { key: 'nextRun', label: 'Next run', descp_key: 'lastRunNote', width: '205px' },
  ]));

  private readonly phoneColumns: TableColumn[] = [
    { key: 'report', label: 'Report', type: 'text', card: 'title' },
    {
      key: 'status',
      label: 'Status',
      type: 'badge',
      badgeMapping: { colors: { active: 'active', paused: 'inactive' } },
    },
    { key: 'merchant', label: 'Merchant', type: 'text', card: 'summary' },
    { key: 'frequency', label: 'Frequency', type: 'text', card: 'summary' },
    { key: 'recipients', label: 'Recipient email', type: 'text' },
    { key: 'formats', label: 'Format', type: 'text' },
    { key: 'nextRun', label: 'Next run', type: 'text' },
    { key: 'lastRun', label: 'Last run', type: 'text' },
  ];

  readonly actionOptions: ActionOption[] = [
    { label: 'Edit', icon: 'edit' },
    { label: 'View logs', icon: 'activity' },
  ];

  /** reportType -> display name, from the report configs. */
  private readonly reportNames = new Map<string, string>();

  // Logs modal
  showLogsModal = false;
  logsScheduleId = '';
  logsTitle = '';

  // In-place edit
  editing: EditingSchedule | null = null;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' = 'success';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Schedules for the current page and status, plus the report names (so rows read "Funnel Report", not "funnel"). */
  load(): void {
    this.isLoading = true;
    this.loadFailed = false;
    const payload: Record<string, unknown> = { page: this.paginator.page, limit: this.paginator.pageSize };
    if (this.selectedStatus.id) payload['status'] = this.selectedStatus.id;

    forkJoin({
      schedules: this.reportsApiService.filterSchedules(payload).pipe(catchError(() => of(null))),
      configs: this.reportsApiService.getReportConfigs().pipe(catchError(() => of(null))),
    })
      .pipe(takeUntil(this.destroy$))
      .subscribe(({ schedules, configs }) => {
        this.isLoading = false;
        this.loadReportNames(configs);

        if (!schedules) {
          this.loadFailed = true;
          this.items = [];
          this.paginator.total = 0;
        } else {
          const body = ((schedules as ScheduleListResponse).data ?? schedules) as { items?: ScheduleRow[]; total?: number };
          this.items = body.items ?? [];
          this.paginator.total = body.total ?? 0;
        }
        this.cdr.detectChanges();
      });
  }

  private loadReportNames(configs: unknown): void {
    const response = configs as { data?: ReportConfigRow[] } | ReportConfigRow[] | null;
    const list = Array.isArray(response) ? response : response?.data ?? [];
    list.forEach(c => this.reportNames.set(c.reportType, c.reportName || c.reportType));
  }

  private reportName(item: ScheduleRow): string {
    return this.reportNames.get(item.reportType) ?? item.reportType;
  }

  /** Daily, Weekly and/or Monthly: every frequency the schedule has switched on. */
  private frequencyLabel(item: ScheduleRow): string {
    const f = item.frequency;
    const on = [
      f?.daily?.enabled ? 'Daily' : '',
      f?.weekly?.enabled ? 'Weekly' : '',
      f?.monthly?.enabled ? 'Monthly' : '',
    ].filter(Boolean);
    if (on.length) return on.join(', ');
    return f?.type ? f.type.charAt(0).toUpperCase() + f.type.slice(1) : '—';
  }

  private formatsLabel(item: ScheduleRow): string {
    const d = item.docFormat;
    const formats = [d?.csv ? 'CSV' : '', d?.pdf ? 'PDF' : '', d?.excel ? 'Excel' : ''].filter(Boolean);
    return formats.length ? formats.join(', ') : '—';
  }

  private recipientsLabel(item: ScheduleRow): string {
    return item.recipients?.emailIds?.join(', ') || '—';
  }

  private dateLabel(value?: string): string {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
  }

  /** The current page, narrowed by the search box, mapped to table rows. */
  get tableRows(): ScheduleTableRow[] {
    const q = this.searchQuery.trim().toLowerCase();
    const filtered = !q
      ? this.items
      : this.items.filter(i =>
          [this.reportName(i), i.name, i.filters?.merchant_name, this.recipientsLabel(i)]
            .some(text => (text ?? '').toLowerCase().includes(q)));

    return filtered.map(item => ({
      id: item._id,
      report: this.reportName(item),
      merchant: item.filters?.merchant_name || item.name || '—',
      recipients: this.recipientsLabel(item),
      recipientFirst: recipientLines(item.recipients?.emailIds).first,
      recipientRest: recipientLines(item.recipients?.emailIds).rest,
      frequency: this.frequencyLabel(item),
      formats: this.formatsLabel(item),
      formatsNote: item.docFormat ? `Format ${this.formatsLabel(item)}` : '',
      status: item.status ?? '—',
      nextRun: this.dateLabel(item.nextScheduledAt),
      lastRun: this.dateLabel(item.lastExecuted),
      lastRunNote: item.lastExecuted ? `Last run ${this.dateLabel(item.lastExecuted)}` : 'Not run yet',
      source: item,
    }));
  }

  get emptyMessage(): string {
    return this.loadFailed ? 'Could not load the schedules. Please try again.' : 'No schedules found';
  }

  onStatusChange(value: PfSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id;
    this.selectedStatus = this.statusOptions.find(o => o.id === id) ?? this.statusOptions[0];
    this.paginator.page = 1;
    this.load();
  }

  onStatusPicked(value: FilterValue): void {
    this.onStatusChange(String((value as PfSelectOption | null)?.id ?? ''));
  }

  onSearchChange(value: string | number): void {
    this.searchQuery = String(value ?? '');
  }

  resetFilters(): void {
    this.searchQuery = '';
    this.selectedStatus = this.statusOptions[0];
    this.paginator.page = 1;
    this.load();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.load();
  }

  onAction(event: { option: ActionOption; row: ScheduleTableRow }): void {
    if (event.option.label === 'Edit') {
      this.edit(event.row.source);
    } else if (event.option.label === 'View logs') {
      this.openLogs(event.row.source);
    }
  }

  /** Opens the schedule's edit form on this page, with the options of the schedule's report. */
  private edit(item: ScheduleRow): void {
    if (this.editing) return; // one edit at a time: the open form is created for a single schedule
    this.editing = {
      id: item._id,
      reportType: item.reportType,
      options: scheduleReportOptions(item.reportType, this.reportName(item)),
    };
  }

  onEditSaved(): void {
    this.notify('Schedule updated successfully', 'success');
    this.load();
  }

  onEditClosed(): void {
    this.editing = null;
  }

  onEditFailed(message: string): void {
    this.editing = null;
    this.notify(message, 'error');
  }

  private notify(message: string, type: 'success' | 'error'): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.showToast = false;
      this.cdr.detectChanges();
    }, 6000);
    this.cdr.detectChanges();
  }

  private openLogs(item: ScheduleRow): void {
    // Logs are keyed by the string schedule id (SCH-xxx), not the MongoDB _id.
    this.logsScheduleId = item.scheduleId || item._id;
    this.logsTitle = `${this.reportName(item)}${item.filters?.merchant_name ? ` - ${item.filters.merchant_name}` : ''}`;
    this.showLogsModal = true;
  }

  closeLogs(): void {
    this.showLogsModal = false;
    this.logsScheduleId = '';
    this.logsTitle = '';
  }
}
