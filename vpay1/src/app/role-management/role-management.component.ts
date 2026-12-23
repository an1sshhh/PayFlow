import { Component, DestroyRef, OnInit, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Observable, Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfChipComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfTableActionEvent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { DialogService } from '../shared/services/dialog.service';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import { RoleAccessParent, RoleEditorData, RoleRow, RoleStatusValue } from './role-management.models';
import {
  NO_BRACES_MESSAGE,
  ROLE_COLUMNS,
  ROLE_DESC_MAX_LENGTH,
  ROLE_MESSAGES,
  ROLE_NAME_MAX_LENGTH,
  ROLE_PAGE_SIZE,
  ROLE_PAGE_SIZE_OPTIONS,
  RoleManagementService,
  STATUS_OPTIONS,
  allGranted,
  emptyFilters,
  roleActions,
  roleFormValue,
  setAll,
  toggleAction,
} from './role-management.service';

/**
 * Masters > Role Management: panel roles with a status and name filter, add / edit a role and
 * its per-page access (every action of every menu parent and child, plus "Select All"), delete.
 */
@Component({
  selector: 'app-role-management',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfChipComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTableComponent,
  ],
  templateUrl: './role-management.component.html',
  styleUrls: ['./role-management.component.scss'],
})
export class RoleManagementComponent implements OnInit {
  private readonly service = inject(RoleManagementService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.roleManagement, 'Edit'),
  );
  protected readonly actions = computed(() => roleActions(this.canEdit()));

  protected readonly columns = ROLE_COLUMNS;
  protected readonly pageSizeOptions = ROLE_PAGE_SIZE_OPTIONS;
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly nameMaxLength = ROLE_NAME_MAX_LENGTH;
  protected readonly descMaxLength = ROLE_DESC_MAX_LENGTH;
  protected readonly textErrors = { pattern: NO_BRACES_MESSAGE };
  protected readonly masterMissingMessage = ROLE_MESSAGES.masterMissing;

  protected readonly filters = new FormGroup({
    name: new FormControl('', { nonNullable: true }),
    status: new FormControl<RoleStatusValue | null>(null),
  });

  /** Any filter set: the empty table then suggests clearing them. */
  protected filtersActive(): boolean {
    return Object.values(this.filters.getRawValue()).some(
      (value) => value !== null && String(value).trim() !== '',
    );
  }

  // ── List ───────────────────────────────────────────────────────────────────
  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<RoleRow[]>([]);
  protected readonly total = signal(0);
  protected readonly page = signal(1);
  protected readonly limit = signal(ROLE_PAGE_SIZE);
  protected readonly deletingId = signal<string | null>(null);
  protected readonly pagination = computed<Pagination | null>(() =>
    this.rows().length
      ? {
          currentPage: this.page(),
          limit: this.limit(),
          totalItems: this.total(),
          totalPages: Math.max(1, Math.ceil(this.total() / this.limit())),
        }
      : null,
  );

  // ── Add / edit modal ───────────────────────────────────────────────────────
  protected readonly editOpen = signal(false);
  protected readonly editLoading = signal(false);
  protected readonly saving = signal(false);
  protected readonly editPending = signal(false);
  protected readonly masterMissing = signal(false);
  /** Id of the role in the modal; null adds a new role. */
  protected readonly editId = signal<string | null>(null);
  protected readonly tree = signal<RoleAccessParent[]>([]);
  protected readonly allSelected = computed(() => allGranted(this.tree()));
  protected readonly editTitle = computed(() => {
    if (!this.editId()) {
      return 'Add role';
    }
    return this.canEdit() ? 'Edit role' : 'View role';
  });
  protected readonly roleForm = this.service.form();

  private listSubscription: Subscription | null = null;
  private editSubscription: Subscription | null = null;

  constructor() {
    this.filters.controls.status.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.applyFilters());

    effect(() => {
      if (!this.canEdit() || this.saving() || this.editLoading()) {
        this.roleForm.disable({ emitEvent: false });
      } else {
        this.roleForm.enable({ emitEvent: false });
      }
    });
  }

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(this.filters.getRawValue(), this.page(), this.limit())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.apiPending.set(false);
          this.rows.set(page.rows);
          this.total.set(page.total);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.total.set(0);
          this.handleError(error, this.apiPending);
        },
      });
  }

  protected applyFilters(): void {
    this.page.set(1);
    this.load();
  }

  protected resetFilters(): void {
    this.filters.reset(emptyFilters(), { emitEvent: false });
    this.page.set(1);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<RoleRow>): void {
    switch (event.action) {
      case 'edit':
      case 'view':
        this.openEditor(event.row._id);
        break;
      case 'delete':
        void this.deleteRole(event.row);
        break;
    }
  }

  protected addRole(): void {
    if (this.canEdit()) {
      this.openEditor(null);
    }
  }

  protected closeEditor(): void {
    this.editSubscription?.unsubscribe();
    this.editOpen.set(false);
    this.editId.set(null);
    this.tree.set([]);
  }

  protected toggleAll(granted: boolean): void {
    if (this.canEdit()) {
      this.tree.update((tree) => setAll(tree, granted));
    }
  }

  protected toggle(parentIndex: number, childIndex: number | null, actionIndex: number): void {
    if (this.canEdit()) {
      this.tree.update((tree) => toggleAction(tree, parentIndex, childIndex, actionIndex));
    }
  }

  protected saveRole(): void {
    if (!this.canEdit() || this.saving() || this.editLoading()) {
      return;
    }
    if (this.roleForm.invalid) {
      revealErrors(this.roleForm);
      return;
    }
    this.saving.set(true);
    this.service
      .save(this.roleForm.getRawValue(), this.tree(), this.editId())
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toaster.success(ROLE_MESSAGES.saved);
          this.closeEditor();
          this.load();
        },
        error: (error: unknown) => this.handleError(error, this.editPending, ROLE_MESSAGES.saveFailed),
      });
  }

  private openEditor(id: string | null): void {
    this.editSubscription?.unsubscribe();
    this.editId.set(id);
    this.tree.set([]);
    this.masterMissing.set(false);
    this.editPending.set(false);
    this.roleForm.reset(roleFormValue(null));
    this.editOpen.set(true);
    this.editLoading.set(true);
    const source: Observable<RoleEditorData> = id ? this.service.loadExisting(id) : this.service.loadNew();
    this.editSubscription = source
      .pipe(
        finalize(() => this.editLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (data) => {
          this.tree.set(data.tree);
          this.masterMissing.set(data.masterMissing);
          if (data.record) {
            this.roleForm.reset(roleFormValue(data.record));
          }
        },
        error: (error: unknown) => this.handleError(error, this.editPending, ROLE_MESSAGES.loadFailed),
      });
  }

  private async deleteRole(row: RoleRow): Promise<void> {
    if (!this.canEdit()) {
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Delete role',
      message: `Are you sure you want to delete the role "${row.name}"? This action cannot be undone.`,
      confirmLabel: 'Delete',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.deletingId.set(row._id);
    this.service
      .delete(row._id)
      .pipe(
        finalize(() => this.deletingId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toaster.success(ROLE_MESSAGES.deleted);
          if (this.rows().length === 1 && this.page() > 1) {
            this.page.update((page) => page - 1);
          }
          this.load();
        },
        error: (error: unknown) => this.handleError(error, this.apiPending, ROLE_MESSAGES.deleteFailed),
      });
  }

  private handleError(error: unknown, pending: { set(value: boolean): void }, fallback?: string): void {
    if (isApiPending(error)) {
      pending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }
}
