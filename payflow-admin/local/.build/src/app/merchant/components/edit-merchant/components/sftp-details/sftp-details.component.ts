/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, inject, Input, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../../../shared/services/api.service';
import { environment } from '../../../../../../environments/environment';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

@Component({
  selector: 'app-sftp-details',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsFieldGroupComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsSwitchComponent,
    VmsToastComponent,
    VmsSpinnerComponent
  ],
  templateUrl: './sftp-details.component.html',
  styleUrl: './sftp-details.component.scss'
})
export class SftpDetailsComponent implements OnInit {
  @Input() merchantId = '';

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  isLoading = false;
  isSaving = false;
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Refund Report Recipients
  refundReportRecipients: { id: string; email: string }[] = [];
  newRefundEmailInput = '';
  editingRefundEmailId: string | null = null;

  private generateId(): string {
    return Date.now().toString(36) + Math.random().toString(36).substring(2, 9);
  }

  // Password Visibility Toggles
  showReportPassword = false;
  showAesKey = false;
  showSftpPrimaryPassword = false;
  showSftpSecondaryPassword = false;
  showPgpPassphrase = false;

  envOptions = [
    { id: 'SIT', itemName: 'SIT' },
    { id: 'UAT', itemName: 'UAT' },
    { id: 'PROD', itemName: 'PROD' }
  ];

  formatOptions = [
    { id: 'csv', itemName: 'CSV' },
    { id: 'xlsx', itemName: 'XLSX' }
  ];

  config: any = this.getDefaultConfig();

  ngOnInit(): void {
    this.loadConfig();
  }

  private getDefaultConfig(): any {
    return {
      sftp_primary: { enabled: false, host: '', port: 22, username: '', password: '', remote_path: '/' },
      sftp_secondary: { enabled: false, host: '', port: 22, username: '', password: '', remote_path: '/' },
      pgp_encryption: { enabled: false, public_key: '', environment: { id: 'SIT', itemName: 'SIT' }, passphrase: '' },
      report_password: '',
      liability_id: '',
      report_format: { id: 'csv', itemName: 'CSV' },
      enable_masking: true,
      aes_key: ''
    };
  }

  loadConfig(): void {
    if (!this.merchantId) return;
    this.isLoading = true;
    this.apiService.post(`${this.API_URL}/base/find/data/byid`, {
      id: this.merchantId,
      model: 'merchant',
      fields: ['sftp_config']
    }).subscribe({
      next: (res: any) => {
        if (res?.sftp_config) {
          const c = res.sftp_config;
          this.config = {
            sftp_primary: c.sftp_primary || this.getDefaultConfig().sftp_primary,
            sftp_secondary: c.sftp_secondary || this.getDefaultConfig().sftp_secondary,
            pgp_encryption: {
              enabled: c.pgp_encryption?.enabled || false,
              public_key: c.pgp_encryption?.public_key || '',
              environment: this.envOptions.find(o => o.id === c.pgp_encryption?.environment) || this.envOptions[0],
              passphrase: c.pgp_encryption?.passphrase || ''
            },
            report_password: c.report_password || '',
            liability_id: c.liability_id || '',
            report_format: this.formatOptions.find(o => o.id === c.report_format) || this.formatOptions[0],
            enable_masking: c.enable_masking !== false,
            aes_key: c.aes_key || ''
          };
          // Support both new format [{ id, email }] and legacy [string]
          this.refundReportRecipients = (c.refund_report_recipients || []).map((r: any) =>
            typeof r === 'string' ? { id: this.generateId(), email: r } : r
          );
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  save(): void {
    if (!this.merchantId) return;
    this.isSaving = true;

    const payload: any = {
      sftp_primary: this.config.sftp_primary,
      sftp_secondary: this.config.sftp_secondary,
      pgp_encryption: {
        enabled: this.config.pgp_encryption.enabled,
        public_key: this.config.pgp_encryption.public_key,
        environment: this.config.pgp_encryption.environment?.id || 'SIT',
        passphrase: this.config.pgp_encryption.passphrase
      },
      report_password: this.config.report_password,
      liability_id: this.config.liability_id,
      report_format: this.config.report_format?.id || 'csv',
      enable_masking: this.config.enable_masking,
      aes_key: this.config.aes_key,
      refund_report_recipients: this.refundReportRecipients.map(r => ({ id: r.id, email: r.email }))
    };

    this.apiService.post(`${this.API_URL}/base/create`, {
      model: 'merchant',
      data: { _id: this.merchantId, sftp_config: payload }
    }).subscribe({
      next: () => {
        this.isSaving = false;
        this.showToastMsg('SFTP configuration saved successfully!', 'success');
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        this.isSaving = false;
        this.showToastMsg(err?.error?.message || 'Failed to save SFTP configuration', 'error');
        this.cdr.detectChanges();
      }
    });
  }

  // ── Refund Report Recipient management ───────────────────────────────────

  private isValidEmail(email: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  addRefundRecipient(): void {
    const email = this.newRefundEmailInput.trim().toLowerCase();
    if (!email) return;
    if (!this.isValidEmail(email)) {
      this.showToastMsg('Please enter a valid email address.', 'error');
      return;
    }
    if (this.refundReportRecipients.some(r => r.email === email)) {
      this.showToastMsg('Email already added.', 'warning');
      return;
    }
    this.refundReportRecipients = [...this.refundReportRecipients, { id: this.generateId(), email }];
    this.newRefundEmailInput = '';
    this.cdr.detectChanges();
  }

  onRefundEmailKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.addRefundRecipient();
    }
  }

  removeRefundRecipient(recipientId: string): void {
    this.refundReportRecipients = this.refundReportRecipients.filter(r => r.id !== recipientId);
    this.cdr.detectChanges();
  }

  editRefundRecipient(recipientId: string): void {
    const recipient = this.refundReportRecipients.find(r => r.id === recipientId);
    if (!recipient) return;
    this.editingRefundEmailId = recipientId;
    this.newRefundEmailInput = recipient.email;
    this.cdr.detectChanges();
  }

  saveEditRefundRecipient(): void {
    if (!this.editingRefundEmailId) return;
    const newEmail = this.newRefundEmailInput.trim().toLowerCase();
    if (!newEmail) return;
    if (!this.isValidEmail(newEmail)) {
      this.showToastMsg('Please enter a valid email address.', 'error');
      return;
    }
    const existing = this.refundReportRecipients.find(r => r.email === newEmail && r.id !== this.editingRefundEmailId);
    if (existing) {
      this.showToastMsg('Email already exists.', 'warning');
      return;
    }
    const idx = this.refundReportRecipients.findIndex(r => r.id === this.editingRefundEmailId);
    if (idx >= 0) {
      this.refundReportRecipients[idx] = { ...this.refundReportRecipients[idx], email: newEmail };
      this.refundReportRecipients = [...this.refundReportRecipients];
    }
    this.editingRefundEmailId = null;
    this.newRefundEmailInput = '';
    this.cdr.detectChanges();
  }

  trackByRecipientId(_index: number, recipient: { id: string; email: string }): string {
    return recipient.id;
  }

  cancelEditRefundRecipient(): void {
    this.editingRefundEmailId = null;
    this.newRefundEmailInput = '';
    this.cdr.detectChanges();
  }
  // ── Password Visibility Toggles ──────────────────────────────────────────

  toggleReportPassword(): void { this.showReportPassword = !this.showReportPassword; }
  toggleAesKey(): void { this.showAesKey = !this.showAesKey; }
  toggleSftpPrimaryPassword(): void { this.showSftpPrimaryPassword = !this.showSftpPrimaryPassword; }
  toggleSftpSecondaryPassword(): void { this.showSftpSecondaryPassword = !this.showSftpSecondaryPassword; }
  togglePgpPassphrase(): void { this.showPgpPassphrase = !this.showPgpPassphrase; }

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
