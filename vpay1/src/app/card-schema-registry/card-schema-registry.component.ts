import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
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
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent } from '../shared/models';
import { DialogService } from '../shared/services/dialog.service';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, paginateRows, revealErrors } from '../shared/utils';
import {
  CardSchemaRow,
  CardSchemaSaveRequest,
  CardSchemaStatus,
  CardSchemaStatusFilter,
} from './card-schema-registry.models';
import {
  CARD_SCHEMA_ACTIONS_COLUMN,
  CARD_SCHEMA_COLUMNS,
  CARD_SCHEMA_NAME_MAX,
  CARD_SCHEMA_PAGE_SIZE,
  CARD_SCHEMA_STATUS_FILTER_OPTIONS,
  CARD_SCHEMA_STATUS_OPTIONS,
  CardSchemaRegistryService,
  filterCardSchemas,
  validRegexValidator,
} from './card-schema-registry.service';

/**
 * Masters > Card Schema Registry: card number patterns per scheme, with search (name or regex),
 * status filter, Add New, Edit and Deactivate (soft delete).
 */
@Component({
  selector: 'app-card-schema-registry',
  standalone: true,
  imports: [
    ReactiveFormsModule,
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
  ],
  templateUrl: './card-schema-registry.component.html',
  styleUrls: ['./card-schema-registry.component.scss'],
})
export class CardSchemaRegistryComponent implements OnInit {
  private readonly service = inject(CardSchemaRegistryService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.cardSchemaRegistry, 'Edit'));
  /**
   * Deactivate needs 'Delete'. The menu entry offers View / Edit, and both rights come from the
   * same API write right, so Edit also allows deactivation.
   */
  protected readonly canDelete = computed(
    () =>
      this.simpleAccess.can(MENU_PERMISSIONS.cardSchemaRegistry, 'Delete') ||
      this.simpleAccess.can(MENU_PERMISSIONS.cardSchemaRegistry, 'Edit'),
  );

  protected readonly statusOptions = CARD_SCHEMA_STATUS_OPTIONS;
  protected readonly statusFilterOptions = CARD_SCHEMA_STATUS_FILTER_OPTIONS;
  protected readonly nameMax = CARD_SCHEMA_NAME_MAX;

  protected readonly actions = computed<PfTableAction<CardSchemaRow>[]>(() => {
    const actions: PfTableAction<CardSchemaRow>[] = [];
    if (this.canEdit()) {
      actions.push({ id: 'edit', label: 'Edit', icon: 'edit' });
    }
    if (this.canDelete()) {
      actions.push({
        id: 'delete',
        label: 'Deactivate',
        icon: 'trash',
        tone: 'warning',
        hidden: (row) => row.statusRaw === 'inactive',
      });
    }
    return actions;
  });
  protected readonly columns = computed<PfTableColumn<CardSchemaRow>[]>(() =>
    this.actions().length ? [...CARD_SCHEMA_COLUMNS, CARD_SCHEMA_ACTIONS_COLUMN] : CARD_SCHEMA_COLUMNS,
  );

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly allRows = signal<CardSchemaRow[]>([]);
  protected readonly searchTerm = signal('');
  protected readonly statusFilter = signal<CardSchemaStatusFilter | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(CARD_SCHEMA_PAGE_SIZE);
  protected readonly deactivatingId = signal<string | null>(null);

  protected readonly filters = new FormGroup({
    search: new FormControl('', { nonNullable: true }),
    status: new FormControl<CardSchemaStatusFilter | null>(null),
  });

  /** Filtered rows (search + status), then the current page of them. */
  private readonly filteredRows = computed(() =>
    filterCardSchemas(this.allRows(), this.searchTerm(), this.statusFilter()),
  );
  private readonly pageData = computed(() => paginateRows(this.filteredRows(), this.page(), this.limit()));
  protected readonly rows = computed(() => this.pageData().rows);
  protected readonly pagination = computed(() => (this.filteredRows().length ? this.pageData().pagination : null));
  protected readonly filtersActive = computed(() => !!this.searchTerm().trim() || !!this.statusFilter());

  // ── Add / Edit modal ────────────────────────────────────────────────────

  protected readonly modalOpen = signal(false);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly formError = signal('');
  protected readonly formPending = signal(false);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(CARD_SCHEMA_NAME_MAX)],
    }),
    regex: new FormControl('', { nonNullable: true, validators: [Validators.required, validRegexValidator] }),
    description: new FormControl('', { nonNullable: true }),
    status: new FormControl<CardSchemaStatus>('active', { nonNullable: true }),
  });

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.load();
  }

  // ── List and filters ────────────────────────────────────────────────────

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list()
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (rows) => {
          this.apiPending.set(false);
          this.allRows.set(rows);
        },
        error: (error: unknown) => {
          this.allRows.set([]);
          this.handleError(error, 'Failed to load card schema entries');
        },
      });
  }

  protected onSearch(term: string): void {
    this.searchTerm.set(term);
    this.page.set(1);
  }

  protected onStatusFilter(value: unknown): void {
    this.statusFilter.set(value === 'all' || value === 'active' || value === 'inactive' ? value : null);
    this.page.set(1);
  }

  protected resetFilters(): void {
    this.filters.reset({ search: '', status: null });
    this.searchTerm.set('');
    this.statusFilter.set(null);
    this.page.set(1);
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
  }

  protected onAction(event: PfTableActionEvent<CardSchemaRow>): void {
    if (event.action === 'edit') {
      this.openEdit(event.row);
    } else if (event.action === 'delete') {
      void this.deactivate(event.row);
    }
  }

  // ── Add / Edit ──────────────────────────────────────────────────────────

  protected addNew(): void {
    if (!this.canEdit()) {
      return;
    }
    this.selectedId.set(null);
    this.form.reset({ name: '', regex: '', description: '', status: 'active' });
    this.openModal();
  }

  private openEdit(row: CardSchemaRow): void {
    if (!this.canEdit()) {
      return;
    }
    this.selectedId.set(row.id);
    this.form.reset({
      name: row.name,
      regex: row.regex,
      description: row.description,
      status: row.statusRaw === 'inactive' ? 'inactive' : 'active',
    });
    this.openModal();
  }

  private openModal(): void {
    this.formError.set('');
    this.formPending.set(false);
    this.modalOpen.set(true);
  }

  protected save(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const body: CardSchemaSaveRequest = {
      name: value.name.trim(),
      regex: value.regex.trim(),
      description: value.description.trim(),
      status: value.status || 'active',
    };
    const id = this.selectedId();
    const request = id ? this.service.update(id, body) : this.service.create(body);
    this.saving.set(true);
    this.formError.set('');
    this.formPending.set(false);
    request
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.modalOpen.set(false);
          this.selectedId.set(null);
          this.toaster.success(
            response.message || (id ? 'Card schema updated successfully' : 'Card schema created successfully'),
          );
          this.load();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.formPending.set(true);
            return;
          }
          this.formError.set(apiErrorMessage(error, id ? 'Failed to update card schema' : 'Failed to create card schema'));
        },
      });
  }

  protected onModalClosed(): void {
    this.selectedId.set(null);
    this.formError.set('');
    this.formPending.set(false);
  }

  // ── Deactivate ──────────────────────────────────────────────────────────

  private async deactivate(row: CardSchemaRow): Promise<void> {
    if (!this.canDelete() || this.deactivatingId()) {
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Deactivate card schema',
      message: `Are you sure you want to deactivate ${row.name}? This will hide it from merchant configurations.`,
      confirmLabel: 'Deactivate',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.deactivatingId.set(row.id);
    this.service
      .deactivate(row.id)
      .pipe(
        finalize(() => this.deactivatingId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Card schema deactivated successfully');
          this.load();
        },
        error: (error: unknown) => this.handleError(error, 'Failed to deactivate card schema'),
      });
  }

  private handleError(error: unknown, fallback: string): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }
}
