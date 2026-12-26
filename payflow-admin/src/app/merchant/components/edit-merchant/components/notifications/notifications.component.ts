/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, inject, OnInit, ChangeDetectorRef, input } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../../../shared/services/api.service';
import { environment } from '../../../../../../environments/environment';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

export interface Recipient {
  email: string;
  statuses: string[];
}

interface TxnEmailConfig {
  enabled: boolean;
  recipients: Recipient[];
  max_retries: number;
  last_update_time: number;
}

@Component({
  selector: 'app-notifications',
  imports: [
    FormsModule,
    VmsFieldGroupComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsSwitchComponent,
    VmsToastComponent,
    VmsSpinnerComponent
],
  templateUrl: './notifications.component.html',
  styleUrl: './notifications.component.scss',
})
export class NotificationsComponent implements OnInit {
  readonly merchantId = input('');

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;

  isLoading = false;
  isSaving = false;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Config state
  isEnabled = false;
  recipients: Recipient[] = [];
  maxRetries = 3;
  lastUpdateTime = 0;
  newEmailInput = '';
  newStatuses: string[] = [];
  isLoadingStatuses = false;

  // Edit mode tracking
  editingRecipient: Recipient | null = null;

  // Status options for multi-select dropdown
  statusOptions: VmsSelectOption[] = [];

  ngOnInit(): void {
    this.loadStatusOptions();
    this.loadConfig();
  }

  // ── Data Loading ───────────────────────────────────────────────────────────

  private loadStatusOptions(): void {
    this.isLoadingStatuses = true;
    this.apiService.get(`${this.API_URL}/base/masters/status-codes`).subscribe({
      next: (res: any) => {
        const items: { abbreviation: string; desc: string }[] = (res.data || res)?.items || [];
        this.statusOptions = items.map(item => ({
          id: item.abbreviation,
          itemName: item.abbreviation,
        }));
        this.isLoadingStatuses = false;
        this.cdr.detectChanges();
      },
      error: () => {
        this.isLoadingStatuses = false;
      },
    });
  }

  private loadConfig(): void {
    const merchantId = this.merchantId();
    if (!merchantId) return;
    this.isLoading = true;
    this.apiService.get(`${this.API_URL}/merchant/txn-notifications/byid/${merchantId}`).subscribe({
      next: (res: any) => {
        const data: TxnEmailConfig = res.data || res;
        this.isEnabled      = data.enabled          ?? false;
        this.recipients     = data.recipients       ?? [];
        this.maxRetries     = data.max_retries      ?? 3;
        this.lastUpdateTime = data.last_update_time ?? 0;
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  // ── Recipient management ───────────────────────────────────────────────────

  addRecipient(): void {
    const email = this.newEmailInput.trim().toLowerCase();
    if (!email) return;
    if (!this.isValidEmail(email)) {
      this.showToastMsg('Please enter a valid email address.', 'error');
      return;
    }
    if (this.recipients.some(r => r.email === email)) {
      this.showToastMsg('Email already added.', 'warning');
      return;
    }
    this.recipients = [...this.recipients, { email, statuses: [...this.newStatuses] }];
    this.newEmailInput = '';
    this.newStatuses = [];
    this.cdr.detectChanges();
  }

  onEmailKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.addRecipient();
    }
  }

  removeRecipient(email: string): void {
    this.recipients = this.recipients.filter(r => r.email !== email);
    this.cdr.detectChanges();
  }

  editRecipient(recipient: Recipient): void {
    this.editingRecipient = recipient;
    this.newEmailInput = recipient.email;
    this.newStatuses = [...(recipient.statuses || [])];
    this.cdr.detectChanges();
  }

  saveEditRecipient(): void {
    if (!this.editingRecipient) return;
    const idx = this.recipients.findIndex(r => r.email === this.editingRecipient!.email);
    if (idx >= 0) {
      this.recipients[idx] = { email: this.editingRecipient.email, statuses: [...this.newStatuses] };
      this.recipients = [...this.recipients]; // trigger change detection
    }
    this.editingRecipient = null;
    this.newEmailInput = '';
    this.newStatuses = [];
    this.cdr.detectChanges();
  }

  cancelEditRecipient(): void {
    this.editingRecipient = null;
    this.newEmailInput = '';
    this.newStatuses = [];
    this.cdr.detectChanges();
  }

  private isValidEmail(email: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  // ── Status selection for the recipient being added ──────────────────────────

  get newStatusSelection(): VmsSelectOption[] {
    return this.newStatuses.map(s => ({ id: s, itemName: s }));
  }

  onNewStatusChange(selected: any): void {
    this.newStatuses = Array.isArray(selected)
      ? selected.map((s: any) => s.id || s)
      : [];
    this.cdr.detectChanges();
  }

  statusLabel(recipient: Recipient): string {
    return recipient.statuses?.length ? recipient.statuses.join(', ') : '—';
  }

  // ── Max retries validation ─────────────────────────────────────────────────

  onMaxRetriesChange(value: string | number): void {
    const num = typeof value === 'number' ? value : parseInt(value, 10);
    if (!isNaN(num)) {
      this.maxRetries = num > 10 ? 0 : Math.max(1, num);
      this.cdr.detectChanges();
    }
  }

  onLastUpdateTimeChange(value: string | number): void {
    const num = typeof value === 'number' ? value : parseInt(value, 10);
    if (!isNaN(num)) {
      this.lastUpdateTime = Math.max(0, num);
      this.cdr.detectChanges();
    }
  }

  // ── Save (called by parent edit-merchant onSave) ───────────────────────────

  save(): void {
    const merchantId = this.merchantId();
    if (!merchantId) return;
    this.isSaving = true;

    const payload: TxnEmailConfig = {
      enabled:               this.isEnabled,
      recipients:            this.recipients,
      max_retries:           this.maxRetries,
      last_update_time:      this.lastUpdateTime,
    };

    this.apiService.put(`${this.API_URL}/merchant/txn-notifications/byid/${merchantId}`, payload).subscribe({
      next: () => {
        this.isSaving = false;
        this.showToastMsg('Notification settings saved successfully!', 'success');
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        this.isSaving = false;
        const msg = err?.error?.message || err?.message || 'Failed to save notification settings.';
        this.showToastMsg(msg, 'error');
        this.cdr.detectChanges();
      },
    });
  }

  // ── Toast helpers ──────────────────────────────────────────────────────────

  private showToastMsg(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
  }
}
