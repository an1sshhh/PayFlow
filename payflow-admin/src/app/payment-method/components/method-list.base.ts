import { DestroyRef, Directive, OnInit, Signal, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../../app.permissions';
import { PfTableAction, PfTableActionEvent, PfTableColumn } from '../../shared/components';
import {
  PaymentMethodCardType,
  PageChangeEvent,
  Pagination,
  PaymentMethodKind,
  SelectOption,
} from '../../shared/models';
import { DialogService, SimpleAccessService, ToasterService } from '../../shared/services';
import { apiErrorMessage } from '../../shared/utils';
import { PaymentMethodConfigService } from '../payment-method-config.service';
import { PaymentMethodLogoStore } from '../payment-method-logo.store';
import { EditEntity, EntityConfig, MethodRow, inSentence } from '../payment-method.models';
import {
  DEFAULT_METHOD_SORT,
  METHOD_PAGE_SIZE,
  PaymentMethodService,
  methodColumns,
  statusFilterOptions,
} from '../payment-method.service';

/**
 * Shared state of the Debit Card, Credit Card, UPI, Wallets and Banks tabs: search / status
 * filters, a paged and sortable Code / Name / Logo / Status table, activate / deactivate (there
 * is no delete), logos fetched as blobs, and the add / edit (or view) modal. Each tab sets its
 * kind, labels and template.
 */
@Directive()
export abstract class MethodListBase implements OnInit {
  protected readonly service = inject(PaymentMethodService);
  protected readonly configService = inject(PaymentMethodConfigService);
  protected readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly simpleAccess = inject(SimpleAccessService);
  protected readonly destroyRef = inject(DestroyRef);

  protected abstract readonly model: PaymentMethodKind;
  /** Singular label, e.g. "Wallet" ("Add Wallet", "Edit Wallet"). */
  protected abstract readonly entityLabel: Signal<string>;
  protected abstract readonly editConfig: Signal<EntityConfig>;

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.paymentMethods, 'Edit'),
  );
  /** Reference panel: create is allowed with Add or Edit access. */
  protected readonly canAdd = computed(
    () => this.canEdit() || this.simpleAccess.can(MENU_PERMISSIONS.paymentMethods, 'Add'),
  );

  protected readonly loading = signal(false);
  protected readonly rows = signal<MethodRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(METHOD_PAGE_SIZE);
  /** API sort: code | -code | name | -name. */
  protected readonly sort = signal<string>(DEFAULT_METHOD_SORT);
  protected readonly togglingId = signal<string | null>(null);
  /** True when the last list request failed (the empty state then says so). */
  protected readonly loadError = signal(false);
  /** Filters sent with the last list request (the live form may hold unapplied edits). */
  private readonly appliedFilters = signal<{ search: string; status: string | null }>({
    search: '',
    status: null,
  });

  /** Logos of the rows on screen (object URLs, revoked on destroy). */
  protected readonly logos = new PaymentMethodLogoStore((id) => this.service.logo(this.model, id));

  protected readonly filters = new FormGroup({
    search: new FormControl('', { nonNullable: true }),
    status: new FormControl<string | null>(null),
  });
  protected readonly statusOptions: SelectOption<string>[] = statusFilterOptions('Suspended');

  protected columns: PfTableColumn<MethodRow>[] = methodColumns('Code', 'Name');
  protected readonly actions = computed<PfTableAction<MethodRow>[]>(() => {
    if (!this.canEdit()) {
      return [{ id: 'view', label: 'View', icon: 'eye' }];
    }
    return [
      { id: 'edit', label: 'Edit', icon: 'edit' },
      {
        id: 'deactivate',
        label: 'Deactivate',
        icon: 'pause',
        tone: 'warning',
        hidden: (row) => !row.active,
        disabled: (row) => this.togglingId() === row.id,
      },
      {
        id: 'activate',
        label: 'Activate',
        icon: 'play',
        hidden: (row) => row.active,
        disabled: (row) => this.togglingId() === row.id,
      },
    ];
  });

  // ── Add / edit modal ──────────────────────────────────────────────────
  protected readonly editOpen = signal(false);
  protected readonly editEntity = signal<EditEntity | null>(null);
  protected readonly editReadOnly = signal(false);
  protected readonly editBusy = signal(false);
  protected readonly editTitle = computed(() => {
    if (!this.editEntity()) {
      return `Add ${inSentence(this.entityLabel())}`;
    }
    return `${this.editReadOnly() ? 'View' : 'Edit'} ${inSentence(this.entityLabel())}`;
  });

  /** Plural in a sentence: "debit cards", "UPI providers". */
  protected readonly pluralLabel = computed(() => `${inSentence(this.entityLabel())}s`);
  /** Count in the toolbar above the table, e.g. "3 debit cards"; empty until a list loaded. */
  protected readonly countText = computed(() => {
    const total = this.pagination()?.totalItems;
    if (total === undefined || total === null) {
      return '';
    }
    return `${total} ${total === 1 ? inSentence(this.entityLabel()) : this.pluralLabel()}`;
  });

  private listSubscription: Subscription | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.logos.destroy());
  }

  /** Card type sent with the cards kind; null on the other tabs. */
  protected cardType(): PaymentMethodCardType | null {
    return null;
  }

  ngOnInit(): void {
    this.load();
  }

  protected logoUrl(id: string): string {
    return this.logos.urls()[id] ?? '';
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(false);
    const filters = this.filters.getRawValue();
    this.appliedFilters.set(filters);
    this.listSubscription = this.service
      .list(
        this.model,
        filters,
        this.page(),
        this.limit(),
        this.sort(),
        this.cardType(),
      )
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          this.rows.set(result.rows);
          this.pagination.set(result.pagination);
          this.logos.sync(result.rows);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.pagination.set(null);
          this.logos.sync([]);
          this.loadError.set(true);
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }

  /**
   * True when the list on screen was requested with a search term or status (the empty state
   * then points at the filters). Unapplied edits in the filter bar do not count.
   */
  protected filtered(): boolean {
    const { search, status } = this.appliedFilters();
    return search.trim().length > 0 || status !== null;
  }

  /** Title of the table's empty state, e.g. "No wallets found". */
  protected emptyTitle(): string {
    return this.loadError()
      ? `Could not load ${this.pluralLabel()}`
      : `No ${this.pluralLabel()} found`;
  }

  /** Hint under the table's empty-state title. */
  protected emptyHint(): string {
    if (this.loadError()) {
      return 'The list could not be loaded. Use Reset or reload the page to try again.';
    }
    return this.filtered()
      ? 'Change or reset the filters to see more.'
      : `No ${this.pluralLabel()} have been added yet.`;
  }

  protected search(): void {
    this.page.set(1);
    this.load();
  }

  protected resetFilters(): void {
    this.filters.reset({ search: '', status: null }, { emitEvent: false });
    this.page.set(1);
    this.limit.set(METHOD_PAGE_SIZE);
    this.sort.set(DEFAULT_METHOD_SORT);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onSort(sort: string): void {
    this.sort.set(sort);
    this.search();
  }

  protected onAction(event: PfTableActionEvent<MethodRow>): void {
    switch (event.action) {
      case 'edit':
        this.openEdit(event.row, false);
        break;
      case 'view':
        this.openEdit(event.row, true);
        break;
      case 'activate':
        this.setActive(event.row, true);
        break;
      case 'deactivate':
        void this.confirmDeactivate(event.row);
        break;
    }
  }

  protected addNew(): void {
    if (!this.canAdd()) {
      this.toaster.error(
        `You do not have permission to create new ${inSentence(this.entityLabel())}s. Please contact your administrator for access.`,
      );
      return;
    }
    this.editEntity.set(null);
    this.editReadOnly.set(false);
    this.editOpen.set(true);
  }

  protected openEdit(row: MethodRow, readOnly: boolean): void {
    this.editEntity.set(this.service.toEditEntity(row, this.logoUrl(row.id)));
    this.editReadOnly.set(readOnly || !this.canEdit());
    this.editOpen.set(true);
  }

  protected onSaved(message: string): void {
    this.toaster.success(message);
    this.closeEdit();
    // A logo may have changed: fetch the logos of the page again.
    this.logos.clear();
    this.load();
  }

  protected closeEdit(): void {
    this.editBusy.set(false);
    this.editOpen.set(false);
  }

  protected onEditClosed(): void {
    this.editEntity.set(null);
    this.editReadOnly.set(false);
    this.editBusy.set(false);
  }

  private async confirmDeactivate(row: MethodRow): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: `Deactivate ${inSentence(this.entityLabel())}`,
      message: `${row.name} (${row.code}) will no longer be offered. Acquirer services keep their settings for it and show it as inactive. You can activate it again at any time.`,
      confirmLabel: 'Deactivate',
      tone: 'warning',
    });
    if (confirmed) {
      this.setActive(row, false);
    }
  }

  private setActive(row: MethodRow, active: boolean): void {
    if (!this.canEdit() || this.togglingId()) {
      return;
    }
    this.togglingId.set(row.id);
    this.service
      .setActive(this.model, row.id, active)
      .pipe(
        finalize(() => this.togglingId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toaster.success(`${row.name} ${active ? 'activated' : 'deactivated'}`);
          this.load();
        },
        error: (error: unknown) => this.toaster.error(apiErrorMessage(error)),
      });
  }
}
