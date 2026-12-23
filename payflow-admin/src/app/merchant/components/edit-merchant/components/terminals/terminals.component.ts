import { Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCardComponent,
  PfInputComponent,
  PfModalComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
  PfTextAreaComponent,
  PfValidationMessageComponent,
} from '../../../../../shared/components';
import { Merchant, PageChangeEvent, Pagination } from '../../../../../shared/models';
import { ToasterService } from '../../../../../shared/services';
import { revealErrors } from '../../../../../shared/utils';
import { MerchantConfigService } from '../../../../merchant-config.service';
import {
  asArray,
  asRecord,
  normalizeUrl,
  plannedError,
  readBool,
  readString,
  validateImageFile,
} from '../../../../merchant.utils';
import {
  TERMINAL_LOGO_MAX_BYTES,
  TERMINAL_LOGO_TYPES,
  TERMINAL_NAME_MAX,
  TERMINAL_NAME_PATTERN,
  TERMINAL_PAGE_SIZE,
  TERMINAL_STATUS_OPTIONS,
  Terminal,
  TerminalRow,
} from './terminals.models';

const WEBSITE_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** TERMINALS tab: the merchant's terminals (TIDs), each with its own API key, site and logo. */
@Component({
  selector: 'app-terminals',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCardComponent,
    PfInputComponent,
    PfModalComponent,
    PfSelectComponent,
    PfTableComponent,
    PfTextAreaComponent,
    PfValidationMessageComponent,
  ],
  templateUrl: './terminals.component.html',
  styleUrls: ['./terminals.component.scss'],
})
export class TerminalsComponent implements OnInit {
  private readonly config = inject(MerchantConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  protected readonly statusOptions = TERMINAL_STATUS_OPTIONS;
  protected readonly nameMax = TERMINAL_NAME_MAX;
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<TerminalRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  private page = 1;
  private limit = TERMINAL_PAGE_SIZE;

  protected readonly columns: PfTableColumn<TerminalRow>[] = [
    { key: 'name', label: 'Terminal name' },
    { key: 'api_key', label: 'API key', type: 'code', copyable: true },
    { key: 'website', label: 'Website', hideOn: 'mobile' },
    { key: 'narration', label: 'Narration', hideOn: 'tablet' },
    { key: 'description', label: 'Description', hideOn: 'tablet' },
    { key: 'logoLabel', label: 'Logo', hideOn: 'mobile' },
    { key: 'statusLabel', label: 'Status' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];
  protected readonly actions = computed<PfTableAction<TerminalRow>[]>(() =>
    this.readOnly() ? [] : [{ id: 'edit', label: 'Edit', icon: 'edit' }],
  );

  protected readonly modalOpen = signal(false);
  protected readonly editingId = signal<string | null>(null);
  protected readonly currentApiKey = signal('');
  protected readonly logoFile = signal<File | null>(null);
  protected readonly logoError = signal('');
  protected readonly hadLogo = signal(false);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(TERMINAL_NAME_MAX),
        Validators.pattern(TERMINAL_NAME_PATTERN),
      ],
    }),
    website: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    color: new FormControl('', {
      nonNullable: true,
      validators: [Validators.pattern(/^#[0-9a-fA-F]{6}$/)],
    }),
    status: new FormControl('A', { nonNullable: true }),
    narration: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(100)] }),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.config
      .getRaw<unknown>(MerchantConfigService.byId('merchant/terminals/byid', this.merchant().id), {
        page: this.page,
        pagesize: this.limit,
      })
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.apiPending.set(false);
          const rows = asArray(response.data).map((item) => this.toRow(asRecord(item)));
          this.rows.set(rows);
          this.pagination.set(
            response.pagination ?? {
              currentPage: this.page,
              limit: this.limit,
              totalPages: 1,
              totalItems: rows.length,
            },
          );
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.pagination.set(null);
          plannedError(error, this.apiPending, this.toaster, 'Failed to load terminals');
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page = event.page;
    this.limit = event.limit;
    this.load();
  }

  protected openCreate(): void {
    this.open(null);
  }

  protected onAction(event: PfTableActionEvent<TerminalRow>): void {
    if (event.action === 'edit') {
      this.open(event.row);
    }
  }

  protected async onLogo(event: Event): Promise<void> {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0] ?? null;
    target.value = '';
    this.logoFile.set(null);
    this.logoError.set('');
    if (!file) {
      return;
    }
    const error = await validateImageFile(file, TERMINAL_LOGO_MAX_BYTES, TERMINAL_LOGO_TYPES);
    if (error) {
      this.logoError.set(error);
      return;
    }
    this.logoFile.set(file);
  }

  protected websiteError(): string {
    const control = this.form.controls.website;
    if (!control.touched || !control.value.trim()) {
      return '';
    }
    return this.validWebsite(control.value) ? '' : 'Please enter a valid website URL';
  }

  protected save(): void {
    if (this.saving()) {
      return;
    }
    if (this.form.invalid || !this.validWebsite(this.form.controls.website.value) || this.logoError()) {
      revealErrors(this.form);
      this.toaster.error(this.logoError() || 'Please fill in all required fields correctly.');
      return;
    }
    const value = this.form.getRawValue();
    const body = new FormData();
    const id = this.editingId();
    if (id) {
      body.append('_id', id);
    }
    body.append('name', value.name.trim());
    body.append('website', normalizeUrl(value.website));
    body.append('color', value.color);
    body.append('status', value.status);
    body.append('narration', value.narration.trim());
    body.append('description', value.description.trim());
    const logo = this.logoFile();
    if (logo) {
      body.append('terminal_logo', logo, logo.name);
    }
    this.saving.set(true);
    this.config
      .post<unknown>(MerchantConfigService.byId('merchant/terminals/byid', this.merchant().id), body)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: () => {
          this.toaster.success(id ? 'Terminal updated successfully.' : 'Terminal created successfully.');
          this.modalOpen.set(false);
          this.load();
        },
        error: (error: unknown) => {
          this.modalOpen.set(false);
          plannedError(error, this.apiPending, this.toaster, 'Failed to save terminal');
        },
      });
  }

  private open(row: TerminalRow | null): void {
    this.editingId.set(row?._id ?? null);
    this.currentApiKey.set(row?.api_key ?? '');
    this.hadLogo.set(row?.has_logo ?? false);
    this.logoFile.set(null);
    this.logoError.set('');
    this.form.reset({
      name: row?.name ?? '',
      website: row?.website ?? '',
      color: row?.color ?? '',
      status: row?.status || 'A',
      narration: row?.narration ?? '',
      description: row?.description ?? '',
    });
    this.modalOpen.set(true);
  }

  private validWebsite(value: string): boolean {
    try {
      const url = new URL(normalizeUrl(value));
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        (url.hostname === 'localhost' || WEBSITE_HOST.test(url.hostname))
      );
    } catch {
      return false;
    }
  }

  private toRow(item: Record<string, unknown>): TerminalRow {
    const terminal: Terminal = {
      _id: readString(item, '_id'),
      name: readString(item, 'name'),
      api_key: readString(item, 'api_key'),
      website: readString(item, 'website'),
      color: readString(item, 'color'),
      narration: readString(item, 'narration'),
      description: readString(item, 'description'),
      status: readString(item, 'status', 'A'),
      has_logo: readBool(item, 'has_logo'),
    };
    return {
      ...terminal,
      id: terminal._id,
      statusLabel:
        TERMINAL_STATUS_OPTIONS.find((option) => option.value === terminal.status)?.label ??
        (terminal.status || '-'),
      logoLabel: terminal.has_logo ? 'Uploaded' : '-',
    };
  }
}
