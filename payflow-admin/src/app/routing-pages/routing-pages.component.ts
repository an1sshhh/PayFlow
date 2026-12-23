import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfInputComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination, SelectOption } from '../shared/models';
import { DialogService, SimpleAccessService, ToasterService } from '../shared/services';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import { RoutingNode, RoutingPageRow, RoutingPanel } from './routing-pages.models';
import {
  NO_PARENT_LABEL,
  PANEL_OPTIONS,
  PERMISSION_OPTIONS,
  ROUTING_PAGE_COLUMNS,
  ROUTING_PAGE_SIZE,
  RoutingPagesService,
  STATUS_OPTIONS,
} from './routing-pages.service';

/**
 * Masters > Routing Pages: the menu / page registry of the admin and merchant panels.
 * Filter by panel and label; add, edit and delete pages with their parent, route, page id,
 * order, permissions, icons and status.
 */
@Component({
  selector: 'app-routing-pages',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfInputComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTableComponent,
  ],
  templateUrl: './routing-pages.component.html',
  styleUrls: ['./routing-pages.component.scss'],
})
export class RoutingPagesComponent implements OnInit {
  private readonly service = inject(RoutingPagesService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.routingPages, 'Edit'),
  );
  protected readonly canDelete = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.routingPages, 'Delete'),
  );

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<RoutingPageRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(ROUTING_PAGE_SIZE);

  /** Every node of both panels (parent lookup + Parent Page options). */
  private readonly nodes = signal<RoutingNode[]>([]);
  private readonly parents = computed(() => this.service.parentMap(this.nodes()));

  protected readonly columns = ROUTING_PAGE_COLUMNS;
  protected readonly panelOptions = PANEL_OPTIONS;
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly noParentLabel = NO_PARENT_LABEL;

  protected readonly actions = computed<PfTableAction<RoutingPageRow>[]>(() => [
    ...(this.canEdit() ? [{ id: 'edit', label: 'Edit', icon: 'edit' as const }] : []),
    ...(this.canDelete()
      ? [{ id: 'delete', label: 'Delete', icon: 'trash' as const, tone: 'warning' as const }]
      : []),
  ]);

  protected readonly filters = new FormGroup({
    panel: new FormControl<RoutingPanel | null>(null),
    label: new FormControl('', { nonNullable: true }),
  });

  /** Any filter set: the empty table then suggests clearing them. */
  protected filtersActive(): boolean {
    return Object.values(this.filters.getRawValue()).some(
      (value) => value !== null && String(value).trim() !== '',
    );
  }

  // ── Add / Edit modal ────────────────────────────────────────────────────
  protected readonly form = this.service.form();
  protected readonly modalOpen = signal(false);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly recordLoading = signal(false);
  protected readonly saving = signal(false);
  protected readonly formPanel = signal<RoutingPanel | null>('admin');
  protected readonly parentOptions = computed<SelectOption[]>(() =>
    this.service.parentOptions(this.nodes(), this.formPanel()),
  );
  protected readonly permissionOptions = signal<SelectOption[]>(PERMISSION_OPTIONS);
  protected readonly modalTitle = computed(() =>
    this.selectedId() ? 'Edit routing page' : 'Add routing page',
  );

  private listSubscription: Subscription | null = null;
  private recordSubscription: Subscription | null = null;

  constructor() {
    // The panel filter applies on change.
    this.filters.controls.panel.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.search());

    // A new panel offers its own top-level pages as parents.
    this.form.controls.panel.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((panel) => {
        this.formPanel.set(panel);
        const parentId = this.form.controls.parentId.value;
        if (parentId && !this.parentOptions().some((option) => option.value === parentId)) {
          this.form.controls.parentId.setValue(null);
        }
      });
  }

  ngOnInit(): void {
    this.loadNodes();
    this.load();
  }

  // ── List ────────────────────────────────────────────────────────────────

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(this.filters.getRawValue(), this.page(), this.limit(), this.parents())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ rows, pagination }) => {
          this.apiPending.set(false);
          this.rows.set(rows);
          this.pagination.set(pagination);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.pagination.set(null);
          this.handleError(error, 'Failed to load routing pages.');
        },
      });
  }

  /** Parent lookups; on failure the Parent Page select just stays empty. */
  private loadNodes(): void {
    this.service
      .allNodes()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (nodes) => {
          this.nodes.set(nodes);
          this.rows.update((rows) => this.service.relabel(rows, this.parents()));
        },
        error: () => this.nodes.set([]),
      });
  }

  protected search(): void {
    this.page.set(1);
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ panel: null, label: '' }, { emitEvent: false });
    this.limit.set(ROUTING_PAGE_SIZE);
    this.search();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<RoutingPageRow>): void {
    if (event.action === 'edit') {
      this.editPage(event.row);
    } else if (event.action === 'delete') {
      void this.deletePage(event.row);
    }
  }

  // ── Add / Edit ──────────────────────────────────────────────────────────

  protected addNew(): void {
    this.recordSubscription?.unsubscribe();
    this.selectedId.set(null);
    this.permissionOptions.set(PERMISSION_OPTIONS);
    this.form.reset({
      panel: 'admin',
      parentId: null,
      label: '',
      route: '',
      pageId: '',
      order: 0,
      access: [],
      icon: '',
      svg: '',
      status: 'true',
    });
    this.formPanel.set('admin');
    this.recordLoading.set(false);
    this.modalOpen.set(true);
  }

  private editPage(row: RoutingPageRow): void {
    this.recordSubscription?.unsubscribe();
    this.selectedId.set(row.id);
    this.recordLoading.set(true);
    this.modalOpen.set(true);
    this.recordSubscription = this.service
      .byId(row.id)
      .pipe(
        finalize(() => this.recordLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (record) => {
          if (!record) {
            this.modalOpen.set(false);
            this.toaster.error('Routing page not found. It may have been deleted.');
            return;
          }
          this.permissionOptions.set([
            ...PERMISSION_OPTIONS,
            ...this.service.extraPermissionOptions(record),
          ]);
          const value = this.service.formValue(record);
          this.formPanel.set(value.panel);
          this.form.reset(value, { emitEvent: false });
        },
        error: (error: unknown) => {
          this.modalOpen.set(false);
          this.handleError(error, 'Failed to load routing page.');
        },
      });
  }

  protected save(): void {
    if (!this.canEdit() || this.saving() || this.recordLoading()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      this.toaster.warning('Panel and Label are required');
      return;
    }
    this.saving.set(true);
    this.service
      .save(this.service.toData(this.form, this.selectedId()))
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Routing page saved successfully');
          this.modalOpen.set(false);
          this.selectedId.set(null);
          this.loadNodes();
          this.load();
        },
        error: (error: unknown) => this.handleError(error, 'Failed to save routing page'),
      });
  }

  protected closeModal(): void {
    this.modalOpen.set(false);
  }

  protected onModalClosed(): void {
    this.recordSubscription?.unsubscribe();
    this.selectedId.set(null);
  }

  // ── Delete ──────────────────────────────────────────────────────────────

  private async deletePage(row: RoutingPageRow): Promise<void> {
    if (!this.canDelete()) {
      this.toaster.error('You do not have permission to delete routing pages.');
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Delete routing page',
      message: `Delete routing page "${row.label}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.loading.set(true);
    this.service
      .remove(row.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Routing page deleted');
          this.loadNodes();
          this.load();
        },
        error: (error: unknown) => {
          this.loading.set(false);
          this.handleError(error, 'Failed to delete routing page');
        },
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
