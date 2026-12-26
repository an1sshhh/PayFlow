import { Component, DestroyRef, Input, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsModalComponent } from '../../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsTableComponent, TableColumn } from '../../../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { environment } from '../../../../../../environments/environment';

/** Row as returned by GET /merchant/terminals/byid/:merchantId (logo bytes are never sent). */
interface Terminal {
  _id: string;
  name: string;
  api_key: string;
  website: string;
  color?: string;
  narration?: string;
  description?: string;
  status: string;
  has_logo: boolean;
}

interface TerminalForm {
  _id: string;
  name: string;
  api_key: string;
  website: string;
  color: string;
  status: string;
  narration: string;
  description: string;
}

type ToastType = 'success' | 'error' | 'warning' | 'info';

// Stored status codes (shared with the merchant panel) → labels shown here.
const STATUS_LABELS: Record<string, string> = { A: 'Approved', R: 'Suspended', S: 'Suspended' };

const DEFAULT_LOGO = '/assets/images/default-terminal-logo.svg';
const LOGO_TYPES = ['image/jpeg', 'image/png', 'image/gif'];
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

/** Image type from the file's leading bytes, or null when unrecognised. */
function detectImageFormat(b: Uint8Array): string | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...b.slice(start, end));
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (ascii(0, 4) === 'GIF8') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const emptyForm = (): TerminalForm => ({
  _id: '', name: '', api_key: '', website: '', color: '#0D1B2A', status: 'A', narration: '', description: ''
});

@Component({
  selector: 'app-terminals',
  imports: [FormsModule, VmsCardComponent, VmsButtonComponent, VmsInputComponent, VmsSelectComponent, VmsModalComponent, VmsTableComponent, VmsPaginationComponent, VmsToastComponent],
  templateUrl: './terminals.component.html',
  styleUrl: './terminals.component.scss'
})
export class TerminalsComponent implements OnInit {
  @Input() merchantId = '';

  private readonly apiService = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  /** Must match the caps in server/controllers/merchant_controller.js saveMerchantTerminal. */
  readonly NAME_MAX = 50;
  readonly NARRATION_MAX = 100;
  readonly DESCRIPTION_MAX = 500;
  readonly DEFAULT_LOGO = DEFAULT_LOGO;

  readonly columns: TableColumn[] = [
    { key: 'name', label: 'Terminal Name' },
    { key: 'api_key', label: 'API Key' },
    { key: 'website', label: 'Website' },
    { key: 'narration', label: 'Narration' },
    { key: 'description', label: 'Description' },
    { key: 'logo', label: 'Logo', type: 'img' },
    {
      key: 'status_label',
      label: 'Status',
      type: 'badge',
      badgeMapping: { colors: { Approved: 'green', Suspended: 'red' } }
    },
  ];
  readonly statusOptions = [
    { id: 'A', itemName: 'Approved' },
    { id: 'R', itemName: 'Suspended' }
  ];

  readonly items = signal<any[]>([]);
  readonly isLoading = signal(false);
  readonly isSaving = signal(false);
  readonly toast = signal<{ message: string; type: ToastType } | null>(null);

  totalRecords = 0;
  currentPage = 1;
  pageSize = 10;

  isModalOpen = false;
  form: TerminalForm = emptyForm();
  currentLogo = '';
  logoFile?: File;
  logoPreview = '';
  logoError = '';

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    if (!this.merchantId) return;
    this.isLoading.set(true);
    this.apiService.get(`${environment.apiUrl}/merchant/terminals/byid/${this.merchantId}?page=${this.currentPage}&pagesize=${this.pageSize}`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          const cacheBust = Date.now();
          const rows: Terminal[] = Array.isArray(res?.data) ? res.data : [];
          this.items.set(rows.map(t => ({
            ...t,
            status_label: STATUS_LABELS[t.status] ?? t.status ?? '-',
            logo: t.has_logo
              ? `${environment.apiUrl}/merchant/assets/image/terminal/${t._id}?t=${cacheBust}`
              : DEFAULT_LOGO
          })));
          this.totalRecords = res?.pagination?.totalItems ?? rows.length;
          this.isLoading.set(false);
        },
        error: (err: any) => {
          this.isLoading.set(false);
          this.showToast(err?.message || 'Failed to load terminals', 'error');
        }
      });
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.load();
  }

  openCreate(): void {
    this.form = emptyForm();
    this.currentLogo = '';
    this.resetLogo();
    this.isModalOpen = true;
  }

  onTableAction(event: { option: any; row: any }): void {
    if (event?.option?.label !== 'Edit' || !event.row) return;
    const t = event.row;
    this.form = {
      _id: t._id,
      name: t.name ?? '',
      api_key: t.api_key ?? '',
      website: t.website ?? '',
      color: t.color || '#0D1B2A',
      status: t.status || 'A',
      narration: t.narration ?? '',
      description: t.description ?? ''
    };
    this.currentLogo = t.has_logo ? t.logo : '';
    this.resetLogo();
    this.isModalOpen = true;
  }

  closeModal(): void {
    this.isModalOpen = false;
  }

  /** vms-select emits the whole option; only the code is stored. */
  onStatusChange(value: string | { id: string } | null): void {
    this.form.status = (value && typeof value === 'object' ? value.id : value) || 'A';
  }

  onLogoInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Reset so choosing the same file again (e.g. after an error) still fires change.
    input.value = '';
    this.resetLogo();
    if (!file) return;

    if (file.size > LOGO_MAX_BYTES) {
      this.logoError = 'File size exceeds 2MB limit. Please upload a smaller file.';
      return;
    }
    // Check the real format from the file's bytes — the extension can lie
    // (e.g. a WebP saved as .png). The server runs the same check.
    file.slice(0, 12).arrayBuffer().then(buffer => {
      const format = detectImageFormat(new Uint8Array(buffer));
      if (!format || !LOGO_TYPES.includes(format)) {
        this.logoError = format === 'image/webp'
          ? 'This file is a WebP image. Only JPEG, PNG and GIF are allowed.'
          : 'This file is not a JPEG, PNG or GIF image.';
        return;
      }
      this.logoFile = file;
      const reader = new FileReader();
      reader.onload = () => this.logoPreview = reader.result as string;
      reader.readAsDataURL(file);
    }).catch(() => this.logoError = 'Could not read the selected file.');
  }

  onLogoError(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (!img.src.endsWith(DEFAULT_LOGO)) img.src = DEFAULT_LOGO;
  }

  get nameError(): string {
    const name = this.form.name.trim();
    if (!name) return 'Terminal name is required';
    if (name.length > this.NAME_MAX) return `Terminal name must not exceed ${this.NAME_MAX} characters`;
    if (!/^[a-zA-Z0-9\s\-_]+$/.test(name)) return 'Terminal name can only contain letters, numbers, spaces, hyphens, and underscores';
    return '';
  }

  /** A bare domain ("example.com") is saved as "https://example.com". */
  private get normalizedWebsite(): string {
    const website = this.form.website.trim();
    return !website || /^[a-z][a-z0-9+.-]*:\/\//i.test(website) ? website : `https://${website}`;
  }

  get websiteError(): string {
    try {
      const url = new URL(this.normalizedWebsite);
      const validHost = url.hostname === 'localhost' || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(url.hostname);
      return (url.protocol === 'http:' || url.protocol === 'https:') && validHost ? '' : 'Please enter a valid website URL';
    } catch {
      return 'Please enter a valid website URL';
    }
  }

  get isFormValid(): boolean {
    return !this.nameError && !this.websiteError && !this.logoError;
  }

  save(): void {
    if (!this.merchantId || this.isSaving()) return;
    if (!this.isFormValid) {
      this.showToast(this.nameError || this.websiteError || this.logoError, 'error');
      return;
    }

    const formData = new FormData();
    if (this.form._id) formData.append('_id', this.form._id);
    formData.append('name', this.form.name.trim());
    formData.append('website', this.normalizedWebsite);
    formData.append('color', this.form.color);
    formData.append('status', this.form.status);
    formData.append('narration', this.form.narration.trim());
    formData.append('description', this.form.description.trim());
    if (this.logoFile) formData.append('terminal_logo', this.logoFile, this.logoFile.name);

    const isEdit = !!this.form._id;
    this.isSaving.set(true);
    this.apiService.postFormData(`/merchant/terminals/byid/${this.merchantId}`, formData)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.isSaving.set(false);
          if (res?.status === false) {
            this.showToast(res?.message || 'Failed to save terminal', 'error');
            return;
          }
          this.showToast(isEdit ? 'Terminal updated successfully!' : 'Terminal created successfully!', 'success');
          this.isModalOpen = false;
          this.load();
        },
        error: (err: any) => {
          this.isSaving.set(false);
          this.showToast(err?.error?.message || err?.message || 'Failed to save terminal', 'error');
        }
      });
  }

  onToastClosed(): void {
    this.toast.set(null);
  }

  private resetLogo(): void {
    this.logoFile = undefined;
    this.logoPreview = '';
    this.logoError = '';
  }

  private showToast(message: string, type: ToastType): void {
    this.toast.set({ message, type });
  }
}
