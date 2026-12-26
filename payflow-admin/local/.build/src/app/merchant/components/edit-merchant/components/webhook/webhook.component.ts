/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, inject, OnInit, ChangeDetectorRef, HostListener, ElementRef, input } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../../../shared/services/api.service';
import { SimpleAccessService } from '../../../../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, TableRow, ActionOption } from '../../../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsModalComponent } from '../../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsConfirmationDialogComponent } from '../../../../../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
import { VmsCheckboxComponent } from '../../../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';

export interface WebhookEntry {
  method: string;
  url: string;
  headers: string;
  tid: string;
  api_key: string;
  isOtherSettingWebhook?: boolean;
  webhookHeader: string; // local-only for editing the merchant webhook_header field
}

@Component({
  selector: 'app-webhook',
  imports: [
    FormsModule,
    VmsCardComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsModalComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsFieldGroupComponent,
    VmsToastComponent,
    VmsConfirmationDialogComponent,
    VmsCheckboxComponent,
    VmsPaginationComponent
],
  templateUrl: './webhook.component.html',
  styleUrl: './webhook.component.scss'
})
export class WebhookComponent implements OnInit {
  readonly merchantId = input('');

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly elRef = inject(ElementRef);
  private readonly destroy$ = new Subject<void>();

  editAccess = false;
  isLoading = false;

  // ── custom terminal dropdown ───────────────────────────────────────────────
  showTerminalDrop = false;
  terminalSearch   = '';

  get filteredTerminalOptions() {
    const q = this.terminalSearch.toLowerCase();
    if (!q) return this.terminalOptions;
    return this.terminalOptions.filter(t =>
      t.name.toLowerCase().includes(q) || t.api_key.toLowerCase().includes(q)
    );
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page || 1;
    this.pageSize = event.pageSize || this.pageSize;
    this.updatePagedData();
  }

  get selectedTerminalLabel(): { name: string; api_key: string } | null {
    const tid = this.extractId(this.form.tid) || (this.form.tid as any);
    return this.terminalOptions.find(t => t.id === tid) ?? null;
  }

  toggleTerminalDrop(): void {
    this.showTerminalDrop = !this.showTerminalDrop;
    if (this.showTerminalDrop) { this.terminalSearch = ''; }
  }

  selectTerminal(opt: { id: string; name: string; api_key: string; itemName: string }): void {
    this.form.tid = opt.id;
    this.showTerminalDrop = false;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (this.showTerminalDrop && !this.elRef.nativeElement.contains(event.target)) {
      this.showTerminalDrop = false;
      this.cdr.detectChanges();
    }
  }

  tableColumns: TableColumn[] = [
    { key: 'url',     label: 'URL' },
    { key: 'tid',     label: 'TERMINAL NAME' },
    { key: 'api_key', label: 'TID' },
  ];

  tableData: TableRow[] = [];
  // displayed (paged) data shown in the table
  displayedTableData: TableRow[] = [];
  // pagination state
  pageSize = 10;
  currentPage = 1;
  totalRecords = 0;
  tableOptions: ActionOption[] = [
    { label: 'Edit',   binding: ['id'], icon: 'edit' },
    { label: 'Delete', binding: ['id'], icon: 'trash' },
  ];

  originalMerchant: any = null;

  isModalOpen  = false;
  modalTitle   = '';
  editIndex: number | null = null;

  emptyForm: WebhookEntry = { method: '', url: '', headers: '', tid: '', api_key: '', isOtherSettingWebhook: false, webhookHeader: '' };
  form: WebhookEntry = { ...this.emptyForm };

  methodOptions = [
    { id: 'GET',    itemName: 'GET' },
    { id: 'POST',   itemName: 'POST' },
    { id: 'PUT',    itemName: 'PUT' },
    { id: 'PATCH',  itemName: 'PATCH' },
    { id: 'DELETE', itemName: 'DELETE' },
  ];

  terminalOptions: { id: string; name: string; api_key: string; itemName: string }[] = [];

  sendCustomWebhook = false;

  showToast    = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // ── confirm delete dialog ─────────────────────────────────────────────────
  showConfirmDialog = false;
  webhookToDelete: TableRow | null = null;

  ngOnInit(): void {
    this.simpleAccessService.getData('Merchant Management', 'Merchant List')
      .pipe(takeUntil(this.destroy$))
      .subscribe(data => {
        if (data?.access?.includes('Edit')) { this.editAccess = true; }
      });
    this.loadTerminals();
    this.loadWebhooks();
  }

  private updatePagedData(): void {
    this.totalRecords = this.tableData.length;
    const start = (this.currentPage - 1) * this.pageSize;
    const end = start + this.pageSize;
    this.displayedTableData = this.tableData.slice(start, end);
    this.cdr.detectChanges();
  }

  private extractId(val: any): string {
    if (!val) return '';
    if (typeof val === 'object') return val.id ?? val._id ?? '';
    return val;
  }

  loadWebhooks(): void {
    this.isLoading = true;
    this.apiService.post('/base/filter', {
      model: 'merchant',
      pagesize: 1,
      page: 1,
      filters: { _id: this.merchantId() }
    }).subscribe({
      next: (res: any) => {
        const merchant = res.data ? res.data.items[0] : res.items?.[0];
        this.originalMerchant = merchant || {};
        this.sendCustomWebhook = !!merchant?.send_custom_webhook;
        const webhooks: any[] = Array.isArray(merchant?.webhook) ? merchant.webhook : [];
        this.tableData = webhooks.map((wh: any, i: number) => {
          if (!wh.method) {
            return {
              id: merchant._id,
              index: i,
              method: '-',
              url: wh.url,
              tid: '-',
              api_key: '-',
              _raw: wh,
            };
          }
          const method  = this.extractId(wh.method) || wh.method || '-';
          const tid     = this.extractId(wh.tid)    || wh.tid    || '';
          const api_key = wh.api_key || this.getTerminalApiKey(tid) || '-';
          return {
            id: merchant._id,
            index: i,
            method,
            url: wh.url,
            tid: this.getTerminalName(tid),
            api_key,
            _raw: wh,
          };
        });
        // reset pagination to first page and update displayed data
        this.currentPage = 1;
        this.updatePagedData();
        if (!this.editAccess) {
          this.tableOptions = [{ label: 'View', binding: ['id'], icon: 'edit' }];
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: () => { this.isLoading = false; }
    });
  }

  loadTerminals(): void {
    this.apiService.post('/base/filter', {
      model: 'terminals',
      filters: { merchant: this.merchantId() },
      sortby: 'createdAt',
      page: 0,
      pagesize: 500,
      sortdirection: -1,
      fields: ['name', '_id', 'api_key', 'merchant']
    }).subscribe({
      next: (res: any) => {
        const items = res.data?.items ?? res.items ?? [];
        this.terminalOptions = items.map((t: any) => ({
          id:       t._id,
          name:     t.name || t._id,
          api_key:  t.api_key || '',
          itemName: t.name || t._id,
        }));
        if (this.originalMerchant?._id) { this.loadWebhooks(); }
        this.cdr.detectChanges();
      },
      error: () => { this.cdr.detectChanges(); }
    });
  }

  openAddModal(): void {
    this.editIndex = null;
    this.form = { ...this.emptyForm };
    this.modalTitle = 'Add Webhook';
    this.isModalOpen = true;
  }

  onTableAction(event: { row: TableRow; action: string; option: any }): void {
    if (event.option.label === 'Delete') {
      this.webhookToDelete = event.row;
      this.showConfirmDialog = true;
    } else {
      const raw: any = event.row['_raw'];
      this.editIndex = event.row['index'] as number;
      if (!raw.method) {
        this.form = {
          method:               '',
          url:                  raw.url || '',
          headers:              '',
          tid:                  '',
          api_key:              '',
          isOtherSettingWebhook: true,
          webhookHeader:        this.originalMerchant?.webhook_header || '',
        };
      } else {
        this.form = {
          method:  this.extractId(raw.method) || raw.method || '',
          url:     raw.url     || '',
          headers: raw.headers || '',
          tid:     this.extractId(raw.tid)    || raw.tid    || '',
          api_key: raw.api_key || '',
          isOtherSettingWebhook: false,
          webhookHeader: '',
        };
      }
      this.modalTitle = this.editAccess ? 'Edit Webhook' : 'View Webhook';
      this.isModalOpen = true;
    }
  }

  onCloseModal(): void {
    this.isModalOpen = false;
    this.editIndex = null;
  }

  private isValidUrl(url: string): boolean {
    return /^https?:\/\/([\w-]+(\.[\w-]+)+)(:\d+)?(\/[^\s]*)?$/.test(url.trim()); // NOSONAR
  }

  saveWebhook(): void {
    // ── Other Settings (Payin Webhook URL) entry ─────────────────────────────
    if (this.form.isOtherSettingWebhook) {
      if (!this.form.url) {
        this.showErrorToast('URL is required.');
        return;
      }
      if (!this.isValidUrl(this.form.url)) {
        this.showErrorToast('Please enter a valid URL (e.g. https://example.com/webhook).');
        return;
      }
      const webhooks: any[] = Array.isArray(this.originalMerchant?.webhook)
        ? [...this.originalMerchant.webhook]
        : [];
      // Store as plain { url } entry — no flag in DB, identified by absence of method
      const entry: any = { url: this.form.url };
      if (this.editIndex !== null) {
        webhooks[this.editIndex] = entry;
      } else {
        webhooks.push(entry);
      }
      this.persist(webhooks, 'save', { webhook_header: this.form.webhookHeader || '' });
      return;
    }

    // ── Normal webhook entry ─────────────────────────────────────────────────
    const method = 'POST';
    const tid    = this.extractId(this.form.tid)    || (this.form.tid as any);

    if (!this.form.url) {
      this.showErrorToast('URL is required.');
      return;
    }
    if (!this.isValidUrl(this.form.url)) {
      this.showErrorToast('Please enter a valid URL (e.g. https://example.com/webhook).');
      return;
    }
    if (this.form.headers.trim()) {
      try { JSON.parse(this.form.headers); }
      catch { this.showErrorToast('Headers must be valid JSON.'); return; }
    }

    const api_key = this.getTerminalApiKey(tid) || this.form.api_key || '';

    const webhooks: WebhookEntry[] = Array.isArray(this.originalMerchant?.webhook)
      ? [...this.originalMerchant.webhook]
      : [];

    const entry: WebhookEntry = {
      method,
      url:     this.form.url,
      headers: this.form.headers,
      tid,
      api_key,
      isOtherSettingWebhook: false,
      webhookHeader: '',
    };

    if (this.editIndex !== null) {
      webhooks[this.editIndex] = entry;
    } else {
      webhooks.push(entry);
    }

    this.persist(webhooks, 'save');
  }

  deleteWebhook(row: TableRow): void {
    const webhooks: any[] = Array.isArray(this.originalMerchant?.webhook)
      ? [...this.originalMerchant.webhook]
      : [];
    const index = row['index'] as number;
    const deletedEntry = webhooks[index];
    webhooks.splice(index, 1);
    // If deleting the payin entry (no method), also clear webhook_header
    const extra: Record<string, any> = (!deletedEntry?.method) ? { webhook_header: '' } : {};
    this.persist(webhooks, 'delete', extra);
  }

  private persist(webhooks: WebhookEntry[], action: 'save' | 'delete', extra: Record<string, any> = {}): void {
    this.isLoading = true;
    this.apiService.post('/base/create', {
      model: 'merchant',
      data: { _id: this.merchantId(), webhook: webhooks, ...extra }
    }).subscribe({
      next: () => {
        this.isModalOpen = false;
        this.isLoading = false;
        this.showSuccessToast(action === 'delete' ? 'Webhook deleted.' : 'Webhook saved.');
        this.loadWebhooks();
      },
      error: () => {
        this.isLoading = false;
        this.showErrorToast(action === 'delete' ? 'Failed to delete webhook.' : 'Failed to save webhook.');
      }
    });
  }

  getTerminalName(tid: string): string {
    return this.terminalOptions.find(o => o.id === tid)?.name ?? (tid || '-');
  }

  getTerminalApiKey(tid: string): string {
    return this.terminalOptions.find(o => o.id === tid)?.api_key ?? '';
  }

  private showSuccessToast(msg: string): void {
    this.toastMessage = msg; this.toastType = 'success'; this.showToast = true;
  }
  private showErrorToast(msg: string): void {
    this.toastMessage = msg; this.toastType = 'error'; this.showToast = true;
  }
  onToastClosed(): void { this.showToast = false; }

  onConfirmDelete(): void {
    if (this.webhookToDelete) {
      this.deleteWebhook(this.webhookToDelete);
      this.showConfirmDialog = false;
      this.webhookToDelete = null;
    }
  }

  onCancelDelete(): void {
    this.showConfirmDialog = false;
    this.webhookToDelete = null;
  }

  saveSendCustomWebhook(): void {
    this.isLoading = true;
    this.apiService.post('/base/create', {
      model: 'merchant',
      data: { _id: this.merchantId(), send_custom_webhook: this.sendCustomWebhook }
    }).subscribe({
      next: () => {
        this.isLoading = false;
        this.showSuccessToast('Settings saved.');
        this.cdr.detectChanges();
      },
      error: () => {
        this.isLoading = false;
        this.showErrorToast('Failed to save settings.');
      }
    });
  }
}
