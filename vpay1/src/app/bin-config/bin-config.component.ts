import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormControl, FormGroup, ReactiveFormsModule, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfTab,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
  PfTabsComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination, SelectOption } from '../shared/models';
import { DialogService, ToasterService, UserService } from '../shared/services';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import { BinConfigFilters, BinRuleFormValue, BinRuleRow, BinStatusKey, BinStatusLabel, BulkUploadComplete } from './bin-config.models';
import {
  BIN_ACTIONS_COLUMN,
  BIN_CARD_TYPE_OPTIONS,
  BIN_COLUMNS,
  BIN_MAX_LENGTH,
  BIN_PAGE_SIZE,
  BIN_SCHEME_OPTIONS,
  BIN_STATUS_FILTER_OPTIONS,
  BIN_STATUS_OPTIONS,
  BIN_TYPE_OPTIONS,
  BinConfigService,
  BinRuleConflictError,
  binFieldError,
  searchRows,
  statusKey,
} from './bin-config.service';
import { BulkBinUploadComponent } from './components/bulk-bin-upload/bulk-bin-upload.component';

type CreateTab = 'manual' | 'bulk';

/** From / To Card: digits only, 6 to 12 digits, not starting with 0. */
function binValidator(label: string): ValidatorFn {
  return (control: AbstractControl<string>): ValidationErrors | null => {
    const message = binFieldError(control.value, label);
    return message ? { bin: message } : null;
  };
}

/** To Card must be greater than or equal to From Card. */
const toNotBelowFrom: ValidatorFn = (control: AbstractControl<string>): ValidationErrors | null => {
  const from = control.parent?.get('from')?.value as string | undefined;
  if (!from || !control.value || binFieldError(from, 'From Card') || binFieldError(control.value, 'To Card')) {
    return null;
  }
  return Number(from) > Number(control.value) ? { bin: 'To card must be greater than or equal to from card' } : null;
};

/** Adds the current value as an option when the list does not offer it (older rules). */
function withValue(options: readonly SelectOption[], value: string | null): SelectOption[] {
  if (!value || options.some((option) => option.value === value)) {
    return [...options];
  }
  return [...options, { value, label: value }];
}

/**
 * Masters > BIN Configuration: BIN range rules of every merchant, filtered by merchant, status and
 * card type, with a BIN search, Add (manual or CSV bulk upload), Edit and Delete.
 */
@Component({
  selector: 'app-bin-config',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    BulkBinUploadComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTableComponent,
    PfTabsComponent,
  ],
  templateUrl: './bin-config.component.html',
  styleUrls: ['./bin-config.component.scss'],
})
export class BinConfigComponent implements OnInit {
  private readonly service = inject(BinConfigService);
  private readonly userService = inject(UserService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.binConfig, 'Edit'));

  protected readonly merchantOptions = this.userService.merchantOptions;
  protected readonly merchantsLoading = this.userService.merchantsLoading;
  protected readonly statusFilterOptions = BIN_STATUS_FILTER_OPTIONS;
  protected readonly cardTypeOptions = BIN_CARD_TYPE_OPTIONS;
  protected readonly statusOptions = BIN_STATUS_OPTIONS;
  protected readonly binMaxLength = BIN_MAX_LENGTH;

  protected readonly columns = computed<PfTableColumn<BinRuleRow>[]>(() =>
    this.canEdit() ? [...BIN_COLUMNS, BIN_ACTIONS_COLUMN] : BIN_COLUMNS,
  );
  protected readonly actions: PfTableAction<BinRuleRow>[] = [
    { id: 'edit', label: 'Edit', icon: 'edit' },
    { id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning' },
  ];

  protected readonly loading = signal(false);
  protected readonly deleting = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly pageRows = signal<BinRuleRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(BIN_PAGE_SIZE);
  protected readonly searchTerm = signal('');
  /** BIN search runs on the rows of the current page. */
  protected readonly rows = computed(() => searchRows(this.pageRows(), this.searchTerm()));
  /** Merchant, status and card type the last load ran with. */
  private readonly appliedFilters = signal<BinConfigFilters>({ merchantId: null, status: null, cardType: null });
  /** A filter or BIN search is applied (picks the empty-table copy). */
  protected readonly hasFilters = computed(() => {
    const { merchantId, status, cardType } = this.appliedFilters();
    return !!(merchantId || status || cardType || this.searchTerm().trim());
  });

  protected readonly filters = new FormGroup({
    merchantId: new FormControl<string | null>(null),
    status: new FormControl<BinStatusLabel | null>(null),
    cardType: new FormControl<string | null>(null),
    search: new FormControl('', { nonNullable: true }),
  });

  // ── Add / Edit ──────────────────────────────────────────────────────────

  protected readonly createOpen = signal(false);
  protected readonly editOpen = signal(false);
  protected readonly createTab = signal<CreateTab>('manual');
  protected readonly createTabs: PfTab[] = [
    { id: 'manual', label: 'Manual' },
    { id: 'bulk', label: 'Bulk upload' },
  ];
  protected readonly saving = signal(false);
  /** A bulk CSV upload is running (the Add modal cannot be closed or switch tabs meanwhile). */
  protected readonly bulkBusy = signal(false);
  protected readonly formError = signal('');
  protected readonly formPending = signal(false);
  protected readonly editing = signal<BinRuleRow | null>(null);

  protected readonly form = new FormGroup({
    merchantId: new FormControl<string | null>(null, Validators.required),
    from: new FormControl('', { nonNullable: true, validators: binValidator('From card') }),
    to: new FormControl('', { nonNullable: true, validators: [binValidator('To card'), toNotBelowFrom] }),
    cardType: new FormControl<string | null>(null),
    scheme: new FormControl<string | null>(null),
    type: new FormControl<string | null>(null),
    status: new FormControl<BinStatusKey>('block', { nonNullable: true }),
    description: new FormControl('', { nonNullable: true }),
  });

  /** Options of the form selects, plus the value of the rule being edited when it is not offered. */
  private readonly editingValues = signal<{ cardType: string | null; scheme: string | null; type: string | null }>({
    cardType: null,
    scheme: null,
    type: null,
  });
  protected readonly formCardTypeOptions = computed(() => withValue(BIN_CARD_TYPE_OPTIONS, this.editingValues().cardType));
  protected readonly formSchemeOptions = computed(() => withValue(BIN_SCHEME_OPTIONS, this.editingValues().scheme));
  protected readonly formTypeOptions = computed(() => withValue(BIN_TYPE_OPTIONS, this.editingValues().type));

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    if (!this.userService.merchants().length && !this.userService.merchantsLoading()) {
      this.userService.loadMerchants().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ error: () => undefined });
    }
    this.form.controls.from.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.form.controls.to.updateValueAndValidity({ emitEvent: false }));
    this.load();
  }

  // ── List ────────────────────────────────────────────────────────────────

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    const filters = this.currentFilters();
    this.appliedFilters.set(filters);
    this.listSubscription = this.service
      .list(filters, this.page(), this.limit())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ rows, pagination }) => {
          this.apiPending.set(false);
          this.pageRows.set(rows);
          this.pagination.set(pagination);
        },
        error: (error: unknown) => {
          this.pageRows.set([]);
          this.pagination.set(null);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load BIN rules'));
        },
      });
  }

  /** Merchant, status and card type apply at once. */
  protected applyFilters(): void {
    this.page.set(1);
    this.load();
  }

  protected onSearch(term: string): void {
    this.searchTerm.set(term ?? '');
  }

  protected resetFilters(): void {
    this.filters.reset({ merchantId: null, status: null, cardType: null, search: '' }, { emitEvent: false });
    this.searchTerm.set('');
    this.applyFilters();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<BinRuleRow>): void {
    if (event.action === 'edit') {
      this.openEdit(event.row);
    } else if (event.action === 'delete') {
      void this.deleteRule(event.row);
    }
  }

  // ── Add ─────────────────────────────────────────────────────────────────

  protected openCreate(): void {
    this.resetForm();
    this.form.controls.merchantId.enable({ emitEvent: false });
    this.form.controls.merchantId.setValue(this.filters.controls.merchantId.value, { emitEvent: false });
    this.createTab.set('manual');
    this.createOpen.set(true);
  }

  protected onCreateTab(tab: string): void {
    if (this.bulkBusy()) return;
    this.createTab.set(tab === 'bulk' ? 'bulk' : 'manual');
  }

  protected submitCreate(): void {
    if (this.saving()) return;
    if (this.form.invalid) {
      revealErrors(this.form);
      if (this.form.controls.merchantId.invalid) {
        this.formError.set('Please select a merchant');
      }
      return;
    }
    this.runSave(this.service.addRule(this.formValue()), () => this.createOpen.set(false));
  }

  protected onBulkComplete(event: BulkUploadComplete): void {
    this.toaster.success(event.message);
    this.createOpen.set(false);
    this.createTab.set('manual');
    this.load();
  }

  // ── Edit ────────────────────────────────────────────────────────────────

  protected openEdit(row: BinRuleRow): void {
    this.resetForm();
    this.editing.set(row);
    this.editingValues.set({ cardType: row.cardType || null, scheme: this.schemeValue(row.scheme), type: row.type || null });
    this.form.controls.merchantId.setValue(this.ruleMerchantId(row), { emitEvent: false });
    this.form.controls.merchantId.disable({ emitEvent: false });
    this.form.patchValue({
      from: row.from,
      to: row.to,
      cardType: row.cardType || null,
      scheme: this.schemeValue(row.scheme),
      type: row.type || null,
      status: statusKey(row.status),
      description: row.description,
    });
    this.editOpen.set(true);
  }

  protected submitEdit(): void {
    const row = this.editing();
    if (!row || this.saving()) return;
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const merchantId = this.ruleMerchantId(row);
    if (!merchantId) {
      this.formError.set('Cannot determine merchant for this rule');
      return;
    }
    this.runSave(this.service.updateRule(merchantId, row.from, this.formValue()), () => this.editOpen.set(false));
  }

  protected onFormClosed(): void {
    this.bulkBusy.set(false);
    this.resetForm();
  }

  /** From / To Card accept digits only. */
  protected keepDigits(control: 'from' | 'to', value: unknown): void {
    const text = typeof value === 'string' ? value : String(value ?? '');
    const digits = text.replace(/\D/g, '').slice(0, BIN_MAX_LENGTH);
    if (digits !== text) {
      this.form.controls[control].setValue(digits);
    }
  }

  // ── Delete ──────────────────────────────────────────────────────────────

  private async deleteRule(row: BinRuleRow): Promise<void> {
    const merchantId = this.ruleMerchantId(row);
    if (!merchantId) {
      this.toaster.error('Cannot determine merchant for this rule');
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Delete BIN rule',
      message: `Are you sure you want to delete this rule (${row.from} - ${row.to})?`,
      confirmLabel: 'Delete',
      tone: 'warning',
    });
    if (!confirmed) return;
    this.deleting.set(true);
    this.service
      .deleteRule({ ...row, merchantId })
      .pipe(
        finalize(() => this.deleting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (message) => {
          this.toaster.success(message);
          this.load();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Error deleting BIN rule'));
        },
      });
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  private runSave(request: ReturnType<BinConfigService['addRule']>, close: () => void): void {
    this.saving.set(true);
    this.formError.set('');
    this.formPending.set(false);
    request
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (message) => {
          this.toaster.success(message);
          close();
          this.load();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.formPending.set(true);
            return;
          }
          if (error instanceof BinRuleConflictError) {
            this.formError.set(error.message);
            return;
          }
          this.formError.set(apiErrorMessage(error, 'Error saving BIN rule'));
        },
      });
  }

  private formValue(): BinRuleFormValue {
    return this.form.getRawValue();
  }

  private schemeValue(scheme: string): string | null {
    if (!scheme) return null;
    const match = BIN_SCHEME_OPTIONS.find((option) => option.value.toLowerCase() === scheme.toLowerCase());
    return match ? match.value : scheme;
  }

  private resetForm(): void {
    this.form.reset(
      { merchantId: null, from: '', to: '', cardType: null, scheme: null, type: null, status: 'block', description: '' },
      { emitEvent: false },
    );
    this.editing.set(null);
    this.editingValues.set({ cardType: null, scheme: null, type: null });
    this.formError.set('');
    this.formPending.set(false);
  }

  /** Merchant of a rule; rules without one fall back to the merchant picked in the filter. */
  private ruleMerchantId(row: BinRuleRow): string {
    return row.merchantId || this.filters.controls.merchantId.value || '';
  }

  private currentFilters(): BinConfigFilters {
    const { merchantId, status, cardType } = this.filters.getRawValue();
    return { merchantId, status, cardType };
  }
}
