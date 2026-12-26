/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, inject, Input, OnInit, OnChanges, SimpleChanges, ChangeDetectorRef } from '@angular/core';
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
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';

interface SftpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  remotePath: string;
}

interface PgpDecryptionConfig {
  passphrase: string;
  privateKey: string;
}

interface PGPDecryptionConfig {
  sourceSftp: SftpConfig;
  destinationSftp: SftpConfig;
  pgpDecryption: PgpDecryptionConfig;
}

@Component({
  selector: 'app-pgp-decryption',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsFieldGroupComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsSwitchComponent,
    VmsToastComponent,
    VmsSpinnerComponent,
    VmsButtonComponent
  ],
  templateUrl: './pgp-decryption.component.html',
  styleUrl: './pgp-decryption.component.scss'
})
export class PgpDecryptionComponent implements OnInit, OnChanges {
  @Input() merchantId = '';

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  isLoading = false;
  isSaving = false;

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  envOptions = [
    { id: 'SIT', itemName: 'SIT' },
    { id: 'UAT', itemName: 'UAT' },
    { id: 'PROD', itemName: 'PROD' }
  ];

  config: PGPDecryptionConfig = this.getDefaultConfig();

  // For masking passwords in UI
  maskedPassword = '••••••••••••••••';

  // Password Visibility Toggles
  showSourceSftpPassword = false;
  showDestSftpPassword = false;
  showPgpPassphrase = false;

  ngOnInit(): void {
    this.loadConfig();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['merchantId'] && changes['merchantId'].currentValue && !changes['merchantId'].firstChange) {
      this.loadConfig();
    }
  }

  private getDefaultConfig(): PGPDecryptionConfig {
    return {
      sourceSftp: {
        host: '',
        port: 22,
        username: '',
        password: '',
        remotePath: '/'
      },
      destinationSftp: {
        host: '',
        port: 22,
        username: '',
        password: '',
        remotePath: '/'
      },
      pgpDecryption: {
        passphrase: '',
        privateKey: ''
      }
    };
  }

  loadConfig(): void {
    if (!this.merchantId) return;
    this.isLoading = true;

    const endpoint = `${this.API_URL}/merchant/${this.merchantId}/pgp-configuration`;
    this.apiService.get(endpoint).subscribe({
      next: (res: any) => {
        if (res?.status && res?.data) {
          const data = res.data;
          this.config = {
            sourceSftp: {
              host: data.sourceSftp?.host || '',
              port: data.sourceSftp?.port || 22,
              username: data.sourceSftp?.username || '',
              password: data.sourceSftp?.password || '',
              remotePath: data.sourceSftp?.remotePath || '/'
            },
            destinationSftp: {
              host: data.destinationSftp?.host || '',
              port: data.destinationSftp?.port || 22,
              username: data.destinationSftp?.username || '',
              password: data.destinationSftp?.password || '',
              remotePath: data.destinationSftp?.remotePath || '/'
            },
            pgpDecryption: {
              passphrase: data.pgpDecryption?.passphrase || '',
              privateKey: data.pgpDecryption?.privateKey || ''
            }
          };
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('Error loading PGP config:', err);
        this.isLoading = false;
        this.showToastMsg('Failed to load PGP configuration', 'error');
        this.cdr.detectChanges();
      }
    });
  }

  save(): void {
    if (!this.merchantId) {
      this.showToastMsg('Merchant ID is required', 'error');
      return;
    }

    if (!this.config.sourceSftp.host || !this.config.sourceSftp.username || !this.config.sourceSftp.remotePath) {
      this.showToastMsg('All Source SFTP fields are required', 'error');
      return;
    }
    if (!this.config.sourceSftp.password || this.config.sourceSftp.password.includes('•')) {
      this.showToastMsg('Source SFTP password must be re-entered', 'error');
      return;
    }

    if (!this.config.destinationSftp.host || !this.config.destinationSftp.username || !this.config.destinationSftp.remotePath) {
      this.showToastMsg('All Destination SFTP fields are required', 'error');
      return;
    }
    if (!this.config.destinationSftp.password || this.config.destinationSftp.password.includes('•')) {
      this.showToastMsg('Destination SFTP password must be re-entered', 'error');
      return;
    }

    if (!this.config.pgpDecryption.privateKey) {
      this.showToastMsg('PGP private key is required', 'error');
      return;
    }

    this.isSaving = true;

    const payload = {
      sourceSftp: this.config.sourceSftp,
      destinationSftp: this.config.destinationSftp,
      pgpDecryption: {
        passphrase: this.config.pgpDecryption.passphrase,
        privateKey: this.config.pgpDecryption.privateKey
      }
    };

    this.apiService.put(`${this.API_URL}/merchant/${this.merchantId}/pgp-configuration`, payload).subscribe({
      next: () => {
        this.isSaving = false;
        this.showToastMsg('PGP Decryption configuration saved successfully!', 'success');
        this.loadConfig();
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        this.isSaving = false;
        this.showToastMsg(err?.error?.message || 'Failed to save PGP configuration', 'error');
        this.cdr.detectChanges();
      }
    });
  }

  onPasswordFocus(fieldName: 'sourceSftpPassword' | 'destSftpPassword'): void {
    if (fieldName === 'sourceSftpPassword') {
      if (this.config.sourceSftp.password === this.maskedPassword) {
        this.config.sourceSftp.password = '';
      }
    } else if (fieldName === 'destSftpPassword') {
      if (this.config.destinationSftp.password === this.maskedPassword) {
        this.config.destinationSftp.password = '';
      }
    }
  }

  onPassphraseFocus(): void {
    if (this.config.pgpDecryption.passphrase === this.maskedPassword) {
      this.config.pgpDecryption.passphrase = '';
    }
  }

  // ── Password Visibility Toggles ──────────────────────────────────────────

  toggleSourceSftpPassword(): void {
    // If the value is the masked placeholder ('••••'), clear it first so user sees
    // an empty field rather than dots when toggling to text mode
    if (this.config.sourceSftp.password?.includes('•')) {
      this.config.sourceSftp.password = '';
    }
    this.showSourceSftpPassword = !this.showSourceSftpPassword;
  }

  toggleDestSftpPassword(): void {
    if (this.config.destinationSftp.password?.includes('•')) {
      this.config.destinationSftp.password = '';
    }
    this.showDestSftpPassword = !this.showDestSftpPassword;
  }

  togglePgpPassphrase(): void {
    if (this.config.pgpDecryption.passphrase?.includes('•')) {
      this.config.pgpDecryption.passphrase = '';
    }
    this.showPgpPassphrase = !this.showPgpPassphrase;
  }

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
