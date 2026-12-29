import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject, viewChild } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import {
  ConfirmationConfig, PfButtonComponent, PfConfirmationDialogComponent, PfDatePickerComponent, PfFilterPillComponent, PfIconComponent, PfInputComponent,
  PfPaginationComponent, PfSearchBarComponent, PfSelectOption, PfSidePanelComponent, PfTableComponent, PfToastComponent, TableColumn,
  PfPillFilter, PfPillValue, PfFilterPillsComponent, injectPhone, shortDateColumns,
} from '../ui';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

/** One row as returned by /txn-user-agent-logs/list and /export. */
interface TxnUaLog {
  _id: string;
  type: string;
  mid: string;
  merchant_name: string;
  trans_id: string;
  merchant_order_token: string;
  ip_address: string;
  x_client_ip_address: string;
  client_name: string;
  client_version: string;
  client_type: string;
  device_type: string;
  created_at: string | null;
}

/** Text fields in the advanced search panel. */
interface AdvancedFilters {
  trans_id: string;
  merchant_order_token: string;
  ip_address: string;
  x_client_ip_address: string;
  client_name: string;
  client_version: string;
}

type DatePreset = 'all' | 'today' | 'yesterday' | 'weekly' | 'monthly' | 'lastMonth' | 'custom';
type SelectKey = 'type' | 'mid' | 'client_type' | 'device_type';

const PAGE_LABEL = 'User-Agent Logs';
const API = '/txn-user-agent-logs';

const TYPE_LABELS: Record<string, string> = {
  intent: 'Intent',
  refund: 'Refund',
  status_check: 'Status Check',
};

const ADVANCED_LABELS: Record<keyof AdvancedFilters, string> = {
  trans_id: 'Transaction ID',
  merchant_order_token: 'Merchant order token',
  ip_address: 'IP address',
  x_client_ip_address: 'X-Client IP',
  client_name: 'Client',
  client_version: 'Client version',
};

const PRESETS: { id: DatePreset; label: string }[] = [
  { id: 'all', label: 'All time' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'weekly', label: 'Last 7 days' },
  { id: 'monthly', label: 'This month' },
  { id: 'lastMonth', label: 'Last month' },
];

/** Export columns, in order: [header, row key]. Shared by CSV and PDF. */
const EXPORT_COLUMNS: [string, string][] = [
  ['Transaction ID', 'trans_id'],
  ['Type', 'type_label'],
  ['Merchant', 'merchant_name'],
  ['MID', 'mid'],
  ['Merchant Order Token', 'merchant_order_token'],
  ['IP Address', 'ip_address'],
  ['X-Client IP', 'x_client_ip_address'],
  ['Created At', 'created_at_fmt'],
  ['Client', 'client_name'],
  ['Client Version', 'client_version'],
  ['Client Type', 'client_type'],
  ['Device Type', 'device_type'],
];

const emptyAdvanced = (): AdvancedFilters => ({
  trans_id: '', merchant_order_token: '', ip_address: '', x_client_ip_address: '', client_name: '', client_version: '',
});

@Component({
  selector: 'app-txn-user-agent-logs',
  imports: [
    DecimalPipe, PfFilterPillsComponent, FormsModule, PfButtonComponent, PfConfirmationDialogComponent, PfDatePickerComponent, PfFilterPillComponent,
    PfIconComponent, PfInputComponent, PfPaginationComponent, PfSearchBarComponent, PfSidePanelComponent, PfTableComponent, PfToastComponent,
  ],
  providers: [DatePipe],
  templateUrl: './txn-user-agent-logs.component.html',
  styleUrl: './txn-user-agent-logs.component.scss',
})
export class TxnUserAgentLogsComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly access = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();

  readonly tableRef = viewChild(PfTableComponent);

  // Permissions (superusers get every action from SimpleAccessService)
  canDelete = false;
  canExport = false;

  paginator = { page: 1, pageSize: 10, total: 0 };
  isLoading = true;
  tableData: any[] = [];

  // ----- Filter draft (applied by its pill or by Search, like Transactions) -----
  protected readonly presets = PRESETS;
  /** The date pill draws its content only while it is open. */
  isPeriodOpen = false;
  selectedPreset: DatePreset = 'all';
  from_date: Date | null = null;
  to_date: Date | null = null;
  readonly maxDate = new Date();

  selected: Record<SelectKey, PfSelectOption[]> = { type: [], mid: [], client_type: [], device_type: [] };
  search = '';
  advanced: AdvancedFilters = emptyAdvanced();

  /** Request body for the filters last applied; paging and exports reuse it. */
  applied: any = { filters: {}, search: '' };
  /** The period last applied; closing the date pill goes back to it. */
  appliedPeriod: { preset: DatePreset; from: Date | null; to: Date | null } = { preset: 'all', from: null, to: null };
  /** Advanced values last applied, shown as pills once they are set. */
  private appliedAdvanced: AdvancedFilters = emptyAdvanced();

  typeOptions: PfSelectOption[] = [];
  merchantOptions: PfSelectOption[] = [];
  clientTypeOptions: PfSelectOption[] = [];
  deviceTypeOptions: PfSelectOption[] = [];

  pillValues: Record<string, PfPillValue> = {};
  pills: PfPillFilter[] = this.buildPills();

  isSearchPopupOpen = false;

  // MID and client type show as a second line to keep the table narrow.
  tableColumns: TableColumn[] = [
    { key: 'trans_id', label: 'Transaction ID' },
    {
      key: 'type_label', label: 'Type', type: 'badge',
      badgeMapping: { colors: { Intent: 'blue', Refund: 'purple', 'Status Check': 'grey' } },
    },
    { key: 'merchant_display', label: 'Merchant', descp_key: 'mid_display', card: 'summary' },
    { key: 'merchant_order_token', label: 'Order token' },
    { key: 'ip_address', label: 'IP address' },
    { key: 'x_client_ip_address', label: 'X-Client IP' },
    { key: 'created_at', label: 'Created at', type: 'date', filterFormat: 'dd MMM yyyy, HH:mm:ss', card: 'summary' },
    { key: 'client_display', label: 'Client', descp_key: 'client_type' },
    { key: 'device_type', label: 'Device' },
  ];

  protected readonly phone = injectPhone();
  protected readonly phoneColumns = shortDateColumns(this.tableColumns, 'created_at');

  // Selection + delete
  selectedIds = new Set<string>();
  showDeleteDialog = false;
  deleting = false;
  deleteDialogConfig: ConfirmationConfig = { title: '', message: '' } as ConfirmationConfig;
  private pendingDeleteIds: string[] = [];
  /** True when the open dialog is for "delete all matching", not the ticked rows. */
  private pendingDeleteAll = false;
  /** Server time of the last list load; delete-all never touches logs newer than this. */
  private listAsOf: string | null = null;

  exporting: 'csv' | 'pdf' | null = null;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  ngOnInit(): void {
    this.access.getData('Masters', PAGE_LABEL).pipe(takeUntil(this.destroy$)).subscribe((data) => {
      const granted = new Set((data?.access || []).map((a: unknown) => String(a).toLowerCase().trim()));
      this.canDelete = granted.has('delete');
      this.canExport = granted.has('export');
      this.cd.detectChanges();
    });
    this.loadOptions();
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ----- Data -----

  private loadOptions(): void {
    this.api.get(`${API}/options`).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        const d = res?.data || {};
        const opts = (values: string[] = [], label = (v: string) => v) => values.map((v) => ({ id: v, itemName: label(v) }));
        this.typeOptions = opts(d.types, (v) => TYPE_LABELS[v] || v);
        this.clientTypeOptions = opts(d.client_types);
        this.deviceTypeOptions = opts(d.device_types);
        this.merchantOptions = (d.merchants || []).map((m: { mid: string; name: string }) => ({
          id: m.mid, itemName: m.name ? `${m.name} (${m.mid})` : m.mid,
        }));
        this.pills = this.buildPills();
        this.cd.detectChanges();
      },
      error: (err) => console.error('Error loading filter options:', err),
    });
  }

  load(): void {
    this.isLoading = true;
    const body = { ...this.applied, sortby: 'created_at', sortdirection: -1, page: this.paginator.page, pagesize: this.paginator.pageSize };
    this.api.post(`${API}/list`, body).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        const rows: TxnUaLog[] = res?.data?.items || [];
        this.paginator.total = res?.data?.pagination?.totalItems || 0;
        this.listAsOf = res?.data?.asOf || null;
        this.tableData = rows.map((r) => this.toDisplay(r));
        this.clearSelection();
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (err) => {
        console.error('Error loading user-agent logs:', err);
        this.isLoading = false;
        this.showError(err?.error?.message || 'Could not load logs.');
      },
    });
  }

  private formatDate(value: string | null): string {
    return value ? (this.datePipe.transform(value, 'yyyy-MM-dd HH:mm:ss') || value) : '';
  }

  private toDisplay(r: TxnUaLog) {
    return {
      ...r,
      id: r._id,
      created_at_short: r.created_at,
      type_label: TYPE_LABELS[r.type] || r.type || 'NA',
      merchant_display: r.merchant_name || r.mid || 'NA',
      mid_display: r.merchant_name ? r.mid : '',
      trans_id: r.trans_id || 'NA',
      merchant_order_token: r.merchant_order_token || 'NA',
      ip_address: r.ip_address || 'NA',
      x_client_ip_address: r.x_client_ip_address || 'NA',
      client_display: [r.client_name, r.client_version].filter(Boolean).join(' ') || 'NA',
      client_type: r.client_type || '',
      device_type: r.device_type || 'NA',
    };
  }

  // ----- Date presets -----

  setPreset(preset: DatePreset): void {
    this.selectedPreset = preset;
    if (preset === 'custom') return;
    if (preset === 'all') {
      this.from_date = null;
      this.to_date = null;
      return;
    }
    const today = new Date();
    const day = (y: number, m: number, d: number) => new Date(y, m, d);
    const y = today.getFullYear(), m = today.getMonth(), d = today.getDate();
    let from = day(y, m, d);
    let to = day(y, m, d);
    switch (preset) {
      case 'yesterday': from = day(y, m, d - 1); to = day(y, m, d - 1); break;
      case 'weekly': from = day(y, m, d - 6); break;
      case 'monthly': from = day(y, m, 1); break;
      case 'lastMonth': from = day(y, m - 1, 1); to = day(y, m, 0); break;
    }
    this.from_date = from;
    this.to_date = to;
  }

  private toDateOrNull(value: Date | string | null | undefined): Date | null {
    if (value === null || value === undefined || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  onFromDateChange(date: Date | string | null): void {
    this.from_date = this.toDateOrNull(date);
    this.selectedPreset = 'custom';
  }

  onToDateChange(date: Date | string | null): void {
    this.to_date = this.toDateOrNull(date);
    this.selectedPreset = 'custom';
  }

  applyPreset(preset: DatePreset): void {
    this.setPreset(preset);
    this.onSearchFilters();
  }

  /** The pill stays open until the dates are right. */
  applyDates(pill: PfFilterPillComponent): void {
    if (this.hasReversedDates()) this.onSearchFilters(); // says what is wrong
    else pill.apply();
  }

  /** Always follows, also after an applied choice. */
  onPeriodClosed(): void {
    this.isPeriodOpen = false;
    this.selectedPreset = this.appliedPeriod.preset;
    this.from_date = this.appliedPeriod.from;
    this.to_date = this.appliedPeriod.to;
  }

  private hasReversedDates(): boolean {
    return !!this.from_date && !!this.to_date && this.from_date.getTime() > this.to_date.getTime();
  }

  /** What the date pill says. Empty for all time. */
  get periodText(): string {
    const { preset, from, to } = this.appliedPeriod;
    if (!from && !to) return '';
    if (preset !== 'custom') return PRESETS.find((p) => p.id === preset)?.label ?? '';
    const day = (date: Date) => this.datePipe.transform(date, 'dd/MM/yyyy') ?? '';
    if (!to) return `From ${day(from!)}`;
    if (!from) return `Until ${day(to)}`;
    return day(from) === day(to) ? day(from) : `${day(from)} – ${day(to)}`;
  }

  // ----- Filter pills -----

  /** The four lists, then the advanced fields that are in use. */
  private buildPills(): PfPillFilter[] {
    return [
      { key: 'type', label: 'Type', type: 'select', multi: true, options: this.typeOptions },
      { key: 'mid', label: 'Merchant', type: 'select', multi: true, options: this.merchantOptions },
      { key: 'client_type', label: 'Client type', type: 'select', multi: true, options: this.clientTypeOptions },
      { key: 'device_type', label: 'Device type', type: 'select', multi: true, options: this.deviceTypeOptions },
      ...(Object.keys(ADVANCED_LABELS) as (keyof AdvancedFilters)[])
        .filter((key) => this.appliedAdvanced[key]?.trim())
        .map((key): PfPillFilter => ({ key, label: ADVANCED_LABELS[key] })),
    ];
  }

  private refreshPills(): void {
    this.pills = this.buildPills();
    this.pillValues = { ...this.selected, ...this.appliedAdvanced };
  }

  onFilter({ key, value }: { key: string; value: PfPillValue }): void {
    if (key in ADVANCED_LABELS) {
      if (!value) {
        this.removeAdvancedFilter(key as keyof AdvancedFilters);
        return;
      }
      this.advanced = { ...this.advanced, [key]: value };
    } else {
      this.selected = { ...this.selected, [key]: value || [] };
    }
    this.onSearchFilters();
  }

  // ----- Apply / reset -----

  private buildApplied(): any {
    const filters: any = {};
    for (const [key, opts] of Object.entries(this.selected)) {
      const ids = (opts || []).map((o) => String(o.id)).filter(Boolean);
      if (ids.length) filters[key] = ids;
    }
    for (const [key, value] of Object.entries(this.advanced)) {
      if (value?.trim()) filters[key] = value.trim();
    }
    if (this.from_date) filters.from_date = this.datePipe.transform(this.from_date, 'yyyy-MM-dd');
    if (this.to_date) filters.to_date = this.datePipe.transform(this.to_date, 'yyyy-MM-dd');
    return { filters, search: this.search.trim() };
  }

  onSearchFilters(): void {
    if (this.hasReversedDates()) {
      this.showError('From Date must be on or before To Date.');
      return;
    }
    this.applied = this.buildApplied();
    this.appliedAdvanced = { ...this.advanced };
    this.appliedPeriod = { preset: this.selectedPreset, from: this.from_date, to: this.to_date };
    this.refreshPills();
    this.paginator.page = 1;
    this.load();
  }

  resetFilters(): void {
    this.setPreset('all');
    this.selected = { type: [], mid: [], client_type: [], device_type: [] };
    this.search = '';
    this.advanced = emptyAdvanced();
    this.onSearchFilters();
  }

  // ----- Advanced search panel -----

  openSearchPopup(): void {
    this.isSearchPopupOpen = true;
  }

  /** Closing without searching drops what was typed. */
  closeSearchPopup(): void {
    this.isSearchPopupOpen = false;
    this.advanced = { ...this.appliedAdvanced };
  }

  onSearchFromPopup(): void {
    this.isSearchPopupOpen = false;
    this.onSearchFilters();
  }

  removeAdvancedFilter(key: keyof AdvancedFilters): void {
    this.advanced = { ...this.advanced, [key]: '' };
    this.appliedAdvanced = { ...this.appliedAdvanced, [key]: '' };
    const filters = { ...this.applied.filters };
    delete filters[key];
    this.applied = { ...this.applied, filters };
    this.refreshPills();
    this.paginator.page = 1;
    this.load();
  }

  onPageClick(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.load();
  }

  // ----- Selection + delete -----

  get selectedCount(): number {
    return this.selectedIds.size;
  }

  onRowSelected(event: { row: any; selected: boolean }): void {
    const id = String(event.row?.id ?? '');
    if (!id) return;
    if (event.selected) this.selectedIds.add(id);
    else this.selectedIds.delete(id);
  }

  onAllRowsSelected(event: { selected: boolean }): void {
    this.selectedIds = new Set(event.selected ? this.tableData.map((r) => String(r.id)) : []);
  }

  private clearSelection(): void {
    this.selectedIds = new Set();
    this.tableRef()?.selectedRows.clear();
  }

  confirmDelete(): void {
    if (!this.canDelete) {
      this.showError('You do not have permission to delete logs.');
      return;
    }
    const ids = [...this.selectedIds];
    if (!ids.length) return;
    this.pendingDeleteIds = ids;
    this.pendingDeleteAll = false;
    this.deleteDialogConfig = {
      title: ids.length > 1 ? 'Delete logs' : 'Delete log',
      message: `Are you sure you want to permanently delete ${ids.length} log${ids.length > 1 ? 's' : ''}? This cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'warning',
      showIcon: true,
      preventClose: false,
    };
    this.showDeleteDialog = true;
    this.cd.detectChanges();
  }

  /** Bulk delete: every log matching the applied filters (all pages). */
  confirmDeleteAll(): void {
    if (!this.canDelete) {
      this.showError('You do not have permission to delete logs.');
      return;
    }
    const total = this.paginator.total;
    if (!total || !this.listAsOf) return;
    this.pendingDeleteIds = [];
    this.pendingDeleteAll = true;
    const filtered = Object.keys(this.applied.filters || {}).length > 0 || !!this.applied.search;
    this.deleteDialogConfig = {
      title: 'Delete all matching logs',
      message: filtered
        ? `Are you sure you want to permanently delete all ${total} log${total > 1 ? 's' : ''} matching the current filters (across all pages)? This cannot be undone.`
        : `No filters are applied. Are you sure you want to permanently delete ALL ${total} log${total > 1 ? 's' : ''}? This cannot be undone.`,
      confirmText: 'Delete all',
      cancelText: 'Cancel',
      type: 'warning',
      showIcon: true,
      preventClose: false,
    };
    this.showDeleteDialog = true;
    this.cd.detectChanges();
  }

  onDeleteConfirmed(): void {
    if (this.pendingDeleteAll) {
      this.deleteAllMatching();
      return;
    }
    const ids = this.pendingDeleteIds;
    if (!ids.length || this.deleting) return;
    this.deleting = true;
    this.api.post<any>(`${API}/delete`, { ids }).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.deleting = false;
        this.closeDeleteDialog();
        if (res?.status === false) {
          this.showError(res?.message || 'Failed to delete logs.');
          return;
        }
        this.showSuccess(res?.message || 'Logs deleted.');
        // Step back a page when every row on the last page was removed.
        if (ids.length >= this.tableData.length && this.paginator.page > 1) this.paginator.page -= 1;
        this.load();
      },
      error: (err) => {
        this.deleting = false;
        this.closeDeleteDialog();
        this.showError(err?.error?.message || 'Failed to delete logs.');
      },
    });
  }

  private deleteAllMatching(): void {
    if (this.deleting || !this.listAsOf) return;
    this.deleting = true;
    const body = { ...this.applied, as_of: this.listAsOf };
    this.api.post<any>(`${API}/delete-matching`, body).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.deleting = false;
        this.closeDeleteDialog();
        if (res?.status === false) {
          this.showError(res?.message || 'Failed to delete logs.');
          return;
        }
        this.showSuccess(res?.message || 'Logs deleted.');
        this.paginator.page = 1;
        this.load();
      },
      error: (err) => {
        this.deleting = false;
        this.closeDeleteDialog();
        this.showError(err?.error?.message || 'Failed to delete logs.');
      },
    });
  }

  /** Also when the dialog is dismissed: a pending "delete all" must not outlive it. */
  closeDeleteDialog(): void {
    this.showDeleteDialog = false;
    this.pendingDeleteIds = [];
    this.pendingDeleteAll = false;
    this.cd.detectChanges();
  }

  // ----- Export (all rows matching the applied filters, server-capped) -----

  export(format: 'csv' | 'pdf'): void {
    if (!this.canExport) {
      this.showError('You do not have permission to export logs.');
      return;
    }
    if (this.exporting) return;
    this.exporting = format;
    this.cd.detectChanges();
    const body = { ...this.applied, sortby: 'created_at', sortdirection: -1 };
    this.api.post<any>(`${API}/export`, body).pipe(takeUntil(this.destroy$)).subscribe({
      next: async (res: any) => {
        const items: TxnUaLog[] = res?.data?.items || [];
        try {
          if (!items.length) {
            this.showError('No logs match the current filters.');
          } else {
            const rows = items.map((r) => this.exportRow(r));
            if (format === 'csv') this.downloadCsv(rows);
            else await this.downloadPdf(rows);
            if (res?.data?.truncated) {
              this.showWarning(`Exported the latest ${res.data.limit} of ${res.data.totalItems} logs. Narrow the filters to export the rest.`);
            }
          }
        } catch (e) {
          console.error('Export failed:', e);
          this.showError('Export failed.');
        } finally {
          this.exporting = null;
          this.cd.detectChanges();
        }
      },
      error: (err) => {
        this.exporting = null;
        this.showError(err?.error?.message || 'Export failed.');
      },
    });
  }

  private exportRow(r: TxnUaLog): string[] {
    const ext: any = { ...r, created_at_fmt: this.formatDate(r.created_at), type_label: TYPE_LABELS[r.type] || r.type };
    return EXPORT_COLUMNS.map(([, key]) => (ext[key] ?? '').toString());
  }

  private fileName(ext: string): string {
    const stamp = this.datePipe.transform(new Date(), 'yyyyMMdd_HHmmss');
    return `user_agent_logs_${stamp}.${ext}`;
  }

  private downloadCsv(rows: string[][]): void {
    const cell = (v: string) => {
      // Neutralise spreadsheet formulas, then quote.
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [EXPORT_COLUMNS.map(([h]) => cell(h)).join(','), ...rows.map((r) => r.map(cell).join(','))];
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    this.saveBlob(blob, this.fileName('csv'));
  }

  private async downloadPdf(rows: string[][]): Promise<void> {
    const { default: jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(PAGE_LABEL, 14, 14);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    let y = 21;
    const f = this.applied.filters || {};
    if (f.from_date || f.to_date) {
      doc.text(`Date Range: ${f.from_date || '*'} - ${f.to_date || '*'}`, 14, y);
      y += 5;
    }
    doc.text(`Generated: ${this.datePipe.transform(new Date(), 'yyyy-MM-dd HH:mm:ss')}`, 14, y);
    y += 5;
    doc.text(`Total Records: ${rows.length}`, 14, y);
    y += 4;

    autoTable(doc, {
      head: [EXPORT_COLUMNS.map(([h]) => h)],
      body: rows,
      startY: y,
      margin: { left: 14, right: 14 },
      styles: { fontSize: 7.5, cellPadding: 2, overflow: 'linebreak', valign: 'middle', lineColor: [220, 220, 220], lineWidth: 0.2 },
      headStyles: { fontStyle: 'bold', fillColor: [89, 23, 107], textColor: [255, 255, 255] },
      alternateRowStyles: { fillColor: [251, 247, 252] },
    });
    doc.save(this.fileName('pdf'));
  }

  private saveBlob(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ----- Toast -----

  private toast(type: 'success' | 'error' | 'warning', message: string): void {
    this.toastType = type;
    this.toastMessage = message;
    this.showToast = true;
    this.cd.detectChanges();
  }
  private showSuccess(m: string): void { this.toast('success', m); }
  private showError(m: string): void { this.toast('error', m); }
  private showWarning(m: string): void { this.toast('warning', m); }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }
}
