/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, forkJoin, of } from 'rxjs';
import { first, catchError } from 'rxjs/operators';

import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsConfirmationDialogComponent, ConfirmationConfig } from '../../../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsModalComponent } from '../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { LogsComponent } from './logs-funnel/logs.component';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

export interface FunnelReportConfig {
  _id?: string;
  merchant_id: string;
  merchant_name: string;
  mid: string;
  status: 'active' | 'suspended';
  recipient_emails: string[];
  report_type: 'daily';
  frequency: 'daily';
  doc_format: 'pdf';
  curr_code?: string;
  cron_expression?: string;
  createdAt?: string;
}

interface Merchant {
  _id: string;
  name: string;
  mid?: string;
}

@Component({
  selector: 'app-funnel-report-schedule',
  standalone: true,
  imports: [CommonModule, FormsModule, VmsSpinnerComponent, VmsToastComponent, VmsConfirmationDialogComponent, VmsSelectComponent, VmsInputComponent, VmsModalComponent, LogsComponent],
  templateUrl: './funnel-report-schedule.component.html',
  styleUrl: './funnel-report-schedule.component.scss'
})
export class FunnelReportScheduleComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  API_URL = environment.apiUrl;

  isLoading = false;
  isSaving = false;
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' = 'success';

  // Raw merchant list
  merchants: Merchant[] = [];

  // Separate VmsSelectOption bindings (same pattern as scheduler modal)
  selectedMerchantOption: VmsSelectOption | null = null;
  selectedStatusOption: VmsSelectOption | null = null;
  selectedCurrencyOption: VmsSelectOption | null = null;

  readonly currencyOptions: VmsSelectOption[] = [
    { id: '',    itemName: 'All Currencies' },
    { id: 'AED', itemName: 'AED' },
    { id: 'INR', itemName: 'INR' },
    { id: 'USD', itemName: 'USD' },
    { id: 'BHD', itemName: 'BHD' },
    { id: 'KWD', itemName: 'KWD' },
    { id: 'OMR', itemName: 'OMR' },
    { id: 'QAR', itemName: 'QAR' },
    { id: 'SAR', itemName: 'SAR' },
  ];

  get merchantOptions(): VmsSelectOption[] {
    return this.merchants.map(m => ({
      id: m._id,
      itemName: m.name || m.mid || m._id
    }));
  }

  get statusOptions(): VmsSelectOption[] {
    return [
      { id: 'active',    itemName: 'Active' },
      { id: 'suspended', itemName: 'Suspended' },
    ];
  }

  // Filter dropdown (only merchants that have configs)
  filterMerchantOption: VmsSelectOption | null = null;
  filterMerchantOptions: VmsSelectOption[] = [];

  // Table
  paginator = { page: 1, pageSize: 10, total: 0 };
  items: FunnelReportConfig[] = [];
  allItems: FunnelReportConfig[] = [];  // full unfiltered page for building filter options
  searchQuery = '';
  selectedMerchantFilter = '';

  // Delete confirmation
  showDeleteDialog = false;
  deleteDialogConfig: ConfirmationConfig = {};
  private pendingDeleteConfig: FunnelReportConfig | null = null;

  // Modal
  showModal = false;
  isEditMode = false;
  form: FunnelReportConfig = this.emptyForm();
  emailInput = '';
  cronExpressionError = '';

  ngOnInit(): void {
    this.loadMerchants();
    this.loadConfigs();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private emptyForm(): FunnelReportConfig {
    return {
      merchant_id: '',
      merchant_name: '',
      mid: '',
      status: 'active',
      recipient_emails: [],
      report_type: 'daily',
      frequency: 'daily',
      doc_format: 'pdf',
      curr_code: '',
      cron_expression: '0 0 * * *',
    };
  }

  loadMerchants(): void {
    this.apiService.post(`${this.API_URL}/base/list`, { model: 'merchant', fields: ['mid', 'name'] })
      .pipe(
        first(),
        catchError(err => {
          console.error('loadMerchants error', err);
          return of({ data: { items: [] } });
        }),
        takeUntil(this.destroy$)
      )
      .subscribe((res: any) => {
        const list = res?.data?.items ?? res?.items ?? [];
        this.merchants = Array.isArray(list) ? list : [];
        this.cdr.detectChanges();
      });
  }

  loadConfigs(): void {
    this.isLoading = true;
    const payload: any = { page: this.paginator.page, pagesize: this.paginator.pageSize };
    if (this.selectedMerchantFilter) payload.merchant_id = this.selectedMerchantFilter;
    this.apiService.post(`${this.API_URL}/base/funnel-report-config/list`, payload)
      .pipe(takeUntil(this.destroy$), catchError(() => of({ items: [], total: 0 })))
      .subscribe((res: any) => {
        this.isLoading = false;
        this.items = res?.data?.items ?? res?.items ?? [];
        this.paginator.total = res?.data?.total ?? res?.total ?? 0;
        this.rebuildFilterOptions();
        this.cdr.detectChanges();
      });
  }

  private rebuildFilterOptions(): void {
    const seen = new Set<string>();
    const opts: VmsSelectOption[] = [];
    for (const item of this.items) {
      if (item.merchant_id && !seen.has(item.merchant_id)) {
        seen.add(item.merchant_id);
        opts.push({ id: item.merchant_id, itemName: item.merchant_name || item.mid || item.merchant_id });
      }
    }
    this.filterMerchantOptions = opts;
  }

  onFilterMerchantSelect(val: VmsSelectOption | string): void {
    const id = typeof val === 'string' ? val : val?.id as string;
    this.selectedMerchantFilter = id || '';
    this.filterMerchantOption = this.filterMerchantOptions.find(o => o.id === id) ?? null;
    this.paginator.page = 1;
    this.loadConfigs();
  }

  resetFilters(): void {
    this.searchQuery = '';
    this.selectedMerchantFilter = '';
    this.filterMerchantOption = null;
    this.paginator.page = 1;
    this.loadConfigs();
  }

  get filteredItems(): FunnelReportConfig[] {
    if (!this.searchQuery.trim()) return this.items;
    const q = this.searchQuery.toLowerCase();
    return this.items.filter(i =>
      i.merchant_name?.toLowerCase().includes(q) ||
      i.mid?.toLowerCase().includes(q) ||
      i.recipient_emails?.some(e => e.toLowerCase().includes(q))
    );
  }

  openAdd(): void {
    this.form = this.emptyForm();
    this.selectedMerchantOption = null;
    this.selectedStatusOption = { id: 'active', itemName: 'Active' };
    this.selectedCurrencyOption = { id: '', itemName: 'All Currencies' };
    this.emailInput = '';
    this.cronExpressionError = '';
    this.isEditMode = false;
    this.showModal = true;
    this.cdr.detectChanges();
  }

  openEdit(config: FunnelReportConfig): void {
    this.form = { ...config, recipient_emails: [...(config.recipient_emails || [])] };
    const merchant = this.merchants.find(m => m._id === config.merchant_id);
    this.selectedMerchantOption = merchant
      ? { id: merchant._id, itemName: merchant.name || merchant.mid || '' }
      : null;
    this.selectedStatusOption = config.status
      ? { id: config.status, itemName: config.status === 'active' ? 'Active' : 'Suspended' }
      : null;
    const currOpt = this.currencyOptions.find(c => c.id === (config.curr_code || ''));
    this.selectedCurrencyOption = currOpt ?? { id: '', itemName: 'All Currencies' };
    this.emailInput = '';
    this.cronExpressionError = '';
    this.isEditMode = true;
    this.showModal = true;
    this.cdr.detectChanges();
  }

  closeModal(): void {
    this.showModal = false;
  }

  // Exact same pattern as scheduler modal's onMerchantSelect
  onMerchantSelect(value: VmsSelectOption | string): void {
    const merchantId = typeof value === 'string' ? value : value?.id as string;
    const merchant = this.merchants.find(m => m._id === merchantId);
    if (merchant) {
      this.form.merchant_id = merchant._id;
      this.form.merchant_name = merchant.name || merchant.mid || '';
      this.form.mid = merchant.mid || '';
      this.selectedMerchantOption = { id: merchant._id, itemName: merchant.name || merchant.mid || '' };
      this.cdr.detectChanges();
    }
  }

  // Exact same pattern as scheduler modal's onStatusChange
  onStatusSelect(value: VmsSelectOption | string): void {
    if (typeof value === 'string') {
      this.form.status = value as any;
    } else if (value && typeof value === 'object') {
      this.form.status = (value.id || value) as any;
      this.selectedStatusOption = value as VmsSelectOption;
    }
    this.cdr.detectChanges();
  }

  onCurrencySelect(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : (value?.id as string) ?? '';
    this.form.curr_code = id;
    this.selectedCurrencyOption = this.currencyOptions.find(c => c.id === id) ?? { id: '', itemName: 'All Currencies' };
    this.cdr.detectChanges();
  }

  onCronExpressionChange(value: string): void {
    this.form.cron_expression = value;
    this.cronExpressionError = this.validateCronExpression(value);
    this.cdr.detectChanges();
  }

  private validateCronExpression(value: string | undefined): string {
    const cron = (value || '').trim();
    if (!cron) {
      return 'Cron is required';
    }

    const parts = cron.split(/\s+/);
    if (parts.length !== 5) {
      return 'Cron must have 5 fields';
    }

    const allowed = /^[\d*,\-/]+$/;
    for (const part of parts) {
      if (!allowed.test(part)) {
        return 'Cron has invalid characters';
      }
    }

    return '';
  }

  addEmail(): void {
    const email = this.emailInput.trim();
    if (!email) return;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      this.showNotification('Invalid email address', 'error');
      return;
    }
    if (!this.form.recipient_emails.includes(email)) {
      this.form.recipient_emails = [...this.form.recipient_emails, email];
    }
    this.emailInput = '';
  }

  removeEmail(email: string): void {
    this.form.recipient_emails = this.form.recipient_emails.filter(e => e !== email);
  }

  onEmailKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') { event.preventDefault(); this.addEmail(); }
  }

  save(): void {
    if (!this.form.merchant_id) {
      this.showNotification('Please select a merchant', 'error');
      return;
    }
    if (!this.form.status) {
      this.showNotification('Please select a status', 'error');
      return;
    }
    if (!this.form.recipient_emails.length) {
      this.showNotification('At least one recipient email is required', 'error');
      return;
    }
    this.cronExpressionError = this.validateCronExpression(this.form.cron_expression);
    if (this.cronExpressionError) {
      this.showNotification(this.cronExpressionError, 'error');
      return;
    }
    this.isSaving = true;
    const payload = { ...this.form };
    const request$ = this.isEditMode
      ? this.apiService.put(`${this.API_URL}/base/funnel-report-config/${this.form._id}`, payload)
      : this.apiService.post(`${this.API_URL}/base/funnel-report-config`, payload);

    request$.pipe(takeUntil(this.destroy$), catchError((err) => {
      this.isSaving = false;
      this.showNotification(err?.error?.message || 'Failed to save', 'error');
      return of(null);
    })).subscribe((res: any) => {
      this.isSaving = false;
      if (res) {
        this.showModal = false;
        this.cdr.detectChanges();
        this.showNotification(this.isEditMode ? 'Config updated' : 'Config created', 'success');
        this.loadConfigs();
      }
    });
  }

  deleteConfig(config: FunnelReportConfig): void {
    this.pendingDeleteConfig = config;
    this.deleteDialogConfig = {
      title: 'Delete Configuration',
      message: `Are you sure you want to delete the config for "${config.merchant_name}"? This action cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'error',
      showIcon: true,
    };
    this.showDeleteDialog = true;
    this.cdr.detectChanges();
  }

  onDeleteConfirmed(): void {
    const config = this.pendingDeleteConfig;
    if (!config?._id) { this.showDeleteDialog = false; return; }
    this.apiService.delete(`${this.API_URL}/base/funnel-report-config/${config._id}`)
      .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe((res: any) => {
        this.showDeleteDialog = false;
        this.pendingDeleteConfig = null;
        if (res !== null) {
          this.showNotification('Config deleted', 'success');
          this.cdr.detectChanges();
          this.loadConfigs();
        }
      });
  }

  onDeleteCancelled(): void {
    this.showDeleteDialog = false;
    this.pendingDeleteConfig = null;
  }

  onPageChange(page: number): void {
    this.paginator.page = page;
    this.loadConfigs();
  }

  get totalPages(): number {
    return Math.ceil(this.paginator.total / this.paginator.pageSize);
  }

  get pageNumbers(): number[] {
    const pages: number[] = [];
    for (let i = 1; i <= this.totalPages; i++) pages.push(i);
    return pages;
  }

  showLogsModal = false;
  logsConfigId = '';
  logsMerchantName = '';

  openLogs(item: FunnelReportConfig): void {
    this.logsConfigId = item._id!;
    this.logsMerchantName = item.merchant_name;
    this.showLogsModal = true;
  }

  closeLogs(): void {
    this.showLogsModal = false;
    this.logsConfigId = '';
    this.logsMerchantName = '';
  }

  private showNotification(message: string, type: 'success' | 'error' | 'warning'): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    setTimeout(() => { this.showToast = false; this.cdr.detectChanges(); }, 6000);
  }
}
