import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { VmsTableComponent, TableColumn, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent, VmsSelectOption } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsDatePickerComponent } from '../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import {
  ConfirmationConfig,
  VmsConfirmationDialogComponent,
} from '../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

/** One row as returned by /acquirer-status-responses/list, /get and /export. */
interface StatusResponse {
  _id: string;
  created_at: string | null;
  trans_id: string;
  merchant_order_token: string;
  mid: string;
  merchant_name: string;
  acquirer_id: string;
  acquirer_name: string;
  acquirer_code: string;
  /** JSON text; empty in /list (the View popup loads it through /get). */
  raw_response: string;
}

/** Text fields in the Advanced Search popup (keys are the server's filter keys). */
interface AdvancedFilters {
  trans_id: string;
  merchant_order_token: string;
}

type DatePreset = 'all' | 'today' | 'yesterday' | 'weekly' | 'monthly' | 'lastMonth' | 'custom';
type SelectKey = 'mid' | 'acquirer_id';

const PAGE_LABEL = 'Acquirer Status Responses';
const API = '/acquirer-status-responses';

const ADVANCED_LABELS: Record<keyof AdvancedFilters, string> = {
  trans_id: 'Transaction ID',
  merchant_order_token: 'Merchant Order Token',
};

/** Export columns, in order: [header, row key]. The PDF leaves out the raw response. */
const EXPORT_COLUMNS: [string, string][] = [
  ['Created At', 'created_at_fmt'],
  ['Transaction ID', 'trans_id'],
  ['Merchant Order Token', 'merchant_order_token'],
  ['Merchant', 'merchant_name'],
  ['MID', 'mid'],
  ['Acquirer', 'acquirer_name'],
  ['Acquirer Code', 'acquirer_code'],
  ['Raw Response', 'raw_response'],
];
const PDF_SKIP = new Set(['raw_response']);

const emptyAdvanced = (): AdvancedFilters => ({ trans_id: '', merchant_order_token: '' });

const emptySelected = (): Record<SelectKey, VmsSelectOption[]> => ({ mid: [], acquirer_id: [] });

@Component({
  selector: 'app-acquirer-status-responses',
  imports: [
    FormsModule,
    VmsTableComponent,
    VmsInputComponent,
    VmsButtonComponent,
    VmsSelectComponent,
    VmsDatePickerComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    VmsToastComponent,
    VmsConfirmationDialogComponent,
  ],
  providers: [DatePipe],
  templateUrl: './acquirer-status-responses.component.html',
  styleUrl: './acquirer-status-responses.component.scss',
})
export class AcquirerStatusResponsesComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly access = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();

  readonly title = PAGE_LABEL;
  readonly tableRef = viewChild(VmsTableComponent);

  // Permissions (superusers get every action from SimpleAccessService)
  canDelete = false;
  canExport = false;

  paginator = { page: 1, pageSize: 10, total: 0 };
  isLoading = true;
  tableData: any[] = [];

  // ----- Filter draft (applied only when Search is pressed, like Transactions) -----
  selectedPreset: DatePreset = 'all';
  from_date: Date | null = null;
  to_date: Date | null = null;
  readonly maxDate = new Date();

  selected: Record<SelectKey, VmsSelectOption[]> = emptySelected();
  search = '';
  advanced: AdvancedFilters = emptyAdvanced();

  /** Request body for the filters last applied; paging, exports and delete-all reuse it. */
  private applied: any = { filters: {}, search: '' };
  /** Advanced values last applied, shown as removable chips. */
  private appliedAdvanced: AdvancedFilters = emptyAdvanced();

  merchantOptions: VmsSelectOption[] = [];
  acquirerOptions: VmsSelectOption[] = [];

  isSearchPopupOpen = false;

  // MID and acquirer code show as a second line to keep the table narrow.
  // The raw response is shown in the View popup only.
  tableColumns: TableColumn[] = [
    { key: 'created_at_fmt', label: 'Created At' },
    { key: 'trans_id', label: 'Transaction ID' },
    { key: 'merchant_order_token', label: 'Merchant Order Token' },
    { key: 'merchant_display', label: 'Merchant', descp_key: 'mid_display' },
    { key: 'acquirer_display', label: 'Acquirer', descp_key: 'acquirer_code' },
  ];

  // The table loads the icon from assets/vms_images/<icon>.svg.
  readonly rowActions: ActionOption[] = [{ label: 'View', icon: 'view' }];

  // View popup
  isViewOpen = false;
  viewLoading = false;
  viewRecord: (StatusResponse & { created_at_fmt: string; raw_response_pretty: string }) | null = null;

  // Selection + delete
  selectedIds = new Set<string>();
  showDeleteDialog = false;
  deleting = false;
  deleteDialogConfig: ConfirmationConfig = { title: '', message: '' } as ConfirmationConfig;
  private pendingDeleteIds: string[] = [];
  /** True when the open dialog is for "delete all matching", not the ticked rows. */
  private pendingDeleteAll = false;
  /** Server time of the last list load; delete-all never touches rows newer than this. */
  private listAsOf: string | null = null;
  /** Number of the latest /list request; an older answer arriving late is ignored. */
  private listRequestSeq = 0;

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
        this.merchantOptions = (d.merchants || []).map((m: { mid: string; name: string }) => ({
          id: m.mid, itemName: m.name ? `${m.name} (${m.mid})` : m.mid,
        }));
        this.acquirerOptions = (d.acquirers || []).map((a: { id: string; name: string }) => ({
          id: a.id, itemName: a.name || a.id,
        }));
        this.cd.detectChanges();
      },
      error: (err) => console.error('Error loading filter options:', err),
    });
  }

  load(): void {
    this.isLoading = true;
    const seq = ++this.listRequestSeq;
    const body = { ...this.applied, sortdirection: -1, page: this.paginator.page, pagesize: this.paginator.pageSize };
    this.api.post(`${API}/list`, body).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        if (seq !== this.listRequestSeq) return;
        const rows: StatusResponse[] = res?.data?.items || [];
        this.paginator.total = res?.data?.pagination?.totalItems || 0;
        this.listAsOf = res?.data?.asOf || null;
        this.tableData = rows.map((r) => this.toDisplay(r));
        this.clearSelection();
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (err) => {
        if (seq !== this.listRequestSeq) return;
        console.error('Error loading acquirer status responses:', err);
        this.isLoading = false;
        this.showError(err?.error?.message || 'Could not load status responses.');
      },
    });
  }

  private formatDate(value: string | null, withMs = false): string {
    if (!value) return '';
    return this.datePipe.transform(value, withMs ? 'yyyy-MM-dd HH:mm:ss.SSS' : 'yyyy-MM-dd HH:mm:ss') || value;
  }

  private toDisplay(r: StatusResponse) {
    return {
      ...r,
      id: r._id,
      created_at_fmt: this.formatDate(r.created_at) || 'NA',
      trans_id: r.trans_id || 'NA',
      merchant_order_token: r.merchant_order_token || 'NA',
      merchant_display: r.merchant_name || r.mid || 'NA',
      mid_display: r.merchant_name ? r.mid : '',
      acquirer_display: r.acquirer_name || r.acquirer_id || 'NA',
      acquirer_code: r.acquirer_code || '',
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

  onSelectChange(key: SelectKey, value: VmsSelectOption[] | null): void {
    this.selected = { ...this.selected, [key]: value || [] };
  }

  // ----- Apply / reset -----

  /**
   * Start / end of the picked day in the user's own timezone, as an ISO time,
   * so the range matches the Created At times the table shows.
   */
  private dayBound(date: Date, endOfDay: boolean): string {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    if (endOfDay) d.setHours(23, 59, 59, 999);
    return d.toISOString();
  }

  private buildApplied(): any {
    const filters: any = {};
    for (const [key, opts] of Object.entries(this.selected)) {
      const ids = (opts || []).map((o) => String(o.id)).filter(Boolean);
      if (ids.length) filters[key] = ids;
    }
    for (const [key, value] of Object.entries(this.advanced)) {
      if (value?.trim()) filters[key] = value.trim();
    }
    if (this.from_date) filters.from_date = this.dayBound(this.from_date, false);
    if (this.to_date) filters.to_date = this.dayBound(this.to_date, true);
    return { filters, search: this.search.trim() };
  }

  onSearchFilters(): void {
    if (this.from_date && this.to_date && this.from_date.getTime() > this.to_date.getTime()) {
      this.showError('From Date must be on or before To Date.');
      return;
    }
    this.applied = this.buildApplied();
    this.appliedAdvanced = { ...this.advanced };
    this.paginator.page = 1;
    this.load();
  }

  resetFilters(): void {
    this.setPreset('all');
    this.selected = emptySelected();
    this.search = '';
    this.advanced = emptyAdvanced();
    this.onSearchFilters();
  }

  /** Enter in a text field runs the search (the Search button is the primary action). */
  onFieldEnter(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT') {
      event.preventDefault();
      this.onSearchFilters();
    }
  }

  // ----- Advanced search popup -----

  openSearchPopup(): void {
    this.isSearchPopupOpen = true;
  }

  closeSearchPopup(): void {
    this.isSearchPopupOpen = false;
  }

  onSearchFromPopup(): void {
    this.closeSearchPopup();
    this.onSearchFilters();
  }

  get advancedFilterChips(): { key: keyof AdvancedFilters; label: string; value: string }[] {
    return (Object.keys(ADVANCED_LABELS) as (keyof AdvancedFilters)[])
      .map((key) => ({ key, label: ADVANCED_LABELS[key], value: (this.appliedAdvanced[key] || '').trim() }))
      .filter((chip) => chip.value);
  }

  removeAdvancedFilter(key: keyof AdvancedFilters): void {
    this.advanced = { ...this.advanced, [key]: '' };
    this.appliedAdvanced = { ...this.appliedAdvanced, [key]: '' };
    const filters = { ...this.applied.filters };
    delete filters[key];
    this.applied = { ...this.applied, filters };
    this.paginator.page = 1;
    this.load();
  }

  onPageClick(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.load();
  }

  // ----- View popup (full raw response) -----

  onActionClicked(event: { option: ActionOption; row: any }): void {
    if (event?.option?.label === 'View' && event.row?.id) this.openView(String(event.row.id));
  }

  /** The record the View popup is waiting for; a late answer for another record is ignored. */
  private viewRequestId: string | null = null;

  private openView(id: string): void {
    this.isViewOpen = true;
    this.viewLoading = true;
    this.viewRecord = null;
    this.viewRequestId = id;
    this.cd.detectChanges();
    this.api.post<any>(`${API}/get`, { id }).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        if (this.viewRequestId !== id) return;
        this.viewLoading = false;
        const rec: StatusResponse | undefined = res?.data;
        if (res?.status === false || !rec) {
          this.closeView();
          this.showError(res?.message || 'Could not load the record.');
          return;
        }
        this.viewRecord = {
          ...rec,
          created_at_fmt: this.formatDate(rec.created_at, true),
          raw_response_pretty: this.prettyJson(rec.raw_response),
        };
        this.cd.detectChanges();
      },
      error: (err) => {
        if (this.viewRequestId !== id) return;
        this.viewLoading = false;
        this.closeView();
        this.showError(err?.error?.message || 'Could not load the record.');
      },
    });
  }

  closeView(): void {
    this.isViewOpen = false;
    this.viewRecord = null;
    this.viewRequestId = null;
    this.cd.detectChanges();
  }

  /** Indents JSON text for reading; anything that is not JSON is shown as it is. */
  private prettyJson(text: string): string {
    if (!text) return '';
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }

  copyText(text: string, what: string): void {
    if (!text || !navigator?.clipboard) return;
    navigator.clipboard.writeText(text).then(
      () => this.showSuccess(`${what} copied.`),
      () => this.showError(`Could not copy ${what.toLowerCase()}.`),
    );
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

  private plural(n: number): string {
    return `${n} record${n === 1 ? '' : 's'}`;
  }

  confirmDelete(): void {
    if (!this.canDelete) {
      this.showError('You do not have permission to delete records.');
      return;
    }
    const ids = [...this.selectedIds];
    if (!ids.length) return;
    this.pendingDeleteIds = ids;
    this.deleteDialogConfig = {
      title: ids.length > 1 ? 'Delete Records' : 'Delete Record',
      message: `Are you sure you want to permanently delete ${this.plural(ids.length)}? This cannot be undone.`,
      confirmText: 'Yes',
      cancelText: 'No',
      type: 'warning',
      showIcon: true,
      preventClose: false,
    };
    this.showDeleteDialog = true;
    this.cd.detectChanges();
  }

  /** Bulk delete: every record matching the applied filters (all pages). */
  confirmDeleteAll(): void {
    if (!this.canDelete) {
      this.showError('You do not have permission to delete records.');
      return;
    }
    const total = this.paginator.total;
    if (!total || !this.listAsOf) return;
    this.pendingDeleteIds = [];
    this.pendingDeleteAll = true;
    const filtered = Object.keys(this.applied.filters || {}).length > 0 || !!this.applied.search;
    this.deleteDialogConfig = {
      title: 'Delete All Matching Records',
      message: filtered
        ? `Are you sure you want to permanently delete all ${this.plural(total)} matching the current filters (across all pages)? This cannot be undone.`
        : `No filters are applied. Are you sure you want to permanently delete ALL ${this.plural(total)}? This cannot be undone.`,
      confirmText: 'Yes, delete all',
      cancelText: 'No',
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
          this.showError(res?.message || 'Failed to delete records.');
          return;
        }
        this.showSuccess(res?.message || 'Records deleted.');
        // Step back a page when every row on the last page was removed.
        if (ids.length >= this.tableData.length && this.paginator.page > 1) this.paginator.page -= 1;
        this.load();
      },
      error: (err) => {
        this.deleting = false;
        this.closeDeleteDialog();
        this.showError(err?.error?.message || 'Failed to delete records.');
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
          this.showError(res?.message || 'Failed to delete records.');
          return;
        }
        this.showSuccess(res?.message || 'Records deleted.');
        this.paginator.page = 1;
        this.load();
      },
      error: (err) => {
        this.deleting = false;
        this.closeDeleteDialog();
        this.showError(err?.error?.message || 'Failed to delete records.');
      },
    });
  }

  onDeleteCancelled(): void {
    this.pendingDeleteIds = [];
    this.pendingDeleteAll = false;
  }

  private closeDeleteDialog(): void {
    this.showDeleteDialog = false;
    this.pendingDeleteIds = [];
    this.pendingDeleteAll = false;
    this.cd.detectChanges();
  }

  // ----- Export (all rows matching the applied filters, server-capped) -----

  export(format: 'csv' | 'pdf'): void {
    if (!this.canExport) {
      this.showError('You do not have permission to export records.');
      return;
    }
    if (this.exporting) return;
    this.exporting = format;
    this.cd.detectChanges();
    const body = { ...this.applied, sortdirection: -1 };
    this.api.post<any>(`${API}/export`, body).pipe(takeUntil(this.destroy$)).subscribe({
      next: async (res: any) => {
        const items: StatusResponse[] = res?.data?.items || [];
        try {
          if (!items.length) {
            this.showError('No records match the current filters.');
          } else {
            if (format === 'csv') this.downloadCsv(items);
            else await this.downloadPdf(items);
            if (res?.data?.truncated) {
              this.showWarning(`Exported the latest ${res.data.limit} of ${res.data.totalItems} records. Narrow the filters to export the rest.`);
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

  private exportRow(r: StatusResponse, columns: [string, string][]): string[] {
    const ext: any = { ...r, created_at_fmt: this.formatDate(r.created_at, true) };
    return columns.map(([, key]) => (ext[key] ?? '').toString());
  }

  private fileName(ext: string): string {
    const stamp = this.datePipe.transform(new Date(), 'yyyyMMdd_HHmmss');
    return `acquirer_status_responses_${stamp}.${ext}`;
  }

  private downloadCsv(items: StatusResponse[]): void {
    const cell = (v: string) => {
      // Neutralise spreadsheet formulas, then quote.
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const rows = items.map((r) => this.exportRow(r, EXPORT_COLUMNS));
    const lines = [EXPORT_COLUMNS.map(([h]) => cell(h)).join(','), ...rows.map((r) => r.map(cell).join(','))];
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    this.saveBlob(blob, this.fileName('csv'));
  }

  private async downloadPdf(items: StatusResponse[]): Promise<void> {
    const { default: jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const columns = EXPORT_COLUMNS.filter(([, key]) => !PDF_SKIP.has(key));

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(PAGE_LABEL, 14, 14);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    let y = 21;
    const f = this.applied.filters || {};
    if (f.from_date || f.to_date) {
      const day = (iso?: string) => (iso ? this.datePipe.transform(iso, 'yyyy-MM-dd') : '*');
      doc.text(`Date Range: ${day(f.from_date)} - ${day(f.to_date)}`, 14, y);
      y += 5;
    }
    doc.text(`Generated: ${this.datePipe.transform(new Date(), 'yyyy-MM-dd HH:mm:ss')}`, 14, y);
    y += 5;
    doc.text(`Total Records: ${items.length} (Raw Response is in the CSV export)`, 14, y);
    y += 4;

    autoTable(doc, {
      head: [columns.map(([h]) => h)],
      body: items.map((r) => this.exportRow(r, columns)),
      startY: y,
      margin: { left: 14, right: 14 },
      styles: { fontSize: 7, cellPadding: 1.8, overflow: 'linebreak', valign: 'middle', lineColor: [220, 220, 220], lineWidth: 0.2 },
      headStyles: { fontStyle: 'bold', fillColor: [26, 95, 190], textColor: [255, 255, 255] },
      alternateRowStyles: { fillColor: [245, 247, 250] },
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
