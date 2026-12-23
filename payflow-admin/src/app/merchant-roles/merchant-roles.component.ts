import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Subscription, forkJoin } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSpinnerComponent,
  PfSwitchComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { DialogService } from '../shared/services/dialog.service';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import {
  MerchantRole,
  MerchantRoleRow,
  MerchantRoleSaveRequest,
  MerchantRouteOption,
  ROUTE_ACCESS_KEYS,
  ROUTE_ACCESS_LABELS,
  RouteAccess,
  RouteAccessKey,
  RoutePermission,
} from './merchant-roles.models';
import {
  MERCHANT_ROLE_ACTIONS_COLUMN,
  MERCHANT_ROLE_COLUMNS,
  MERCHANT_ROLE_PAGE_SIZE,
  MerchantRolesService,
} from './merchant-roles.service';

type AccessGroup = FormGroup<Record<RouteAccessKey, FormControl<boolean>>>;

function accessGroup(access: RouteAccess): AccessGroup {
  return new FormGroup({
    view: new FormControl(access.view, { nonNullable: true }),
    create: new FormControl(access.create, { nonNullable: true }),
    update: new FormControl(access.update, { nonNullable: true }),
    delete: new FormControl(access.delete, { nonNullable: true }),
  });
}

/**
 * Masters > Merchant Roles: merchant user roles (name, description, status) with a View / Create /
 * Update / Delete matrix over the active merchant routes. Add Role, Edit and Delete (refused while
 * a merchant user holds the role).
 */
@Component({
  selector: 'app-merchant-roles',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSpinnerComponent,
    PfSwitchComponent,
    PfTableComponent,
  ],
  templateUrl: './merchant-roles.component.html',
  styleUrls: ['./merchant-roles.component.scss'],
})
export class MerchantRolesComponent implements OnInit {
  private readonly service = inject(MerchantRolesService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.merchantRoles, 'Edit'));

  protected readonly columns = computed<PfTableColumn<MerchantRoleRow>[]>(() =>
    this.canEdit() ? [...MERCHANT_ROLE_COLUMNS, MERCHANT_ROLE_ACTIONS_COLUMN] : MERCHANT_ROLE_COLUMNS,
  );
  protected readonly actions: PfTableAction<MerchantRoleRow>[] = [
    { id: 'edit', label: 'Edit', icon: 'edit' },
    { id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning' },
  ];
  protected readonly accessKeys = ROUTE_ACCESS_KEYS;
  protected readonly accessLabels = ROUTE_ACCESS_LABELS;
  /**
   * Below 768px the matrix header is hidden, so each checkbox shows its own View / Create ...
   * label; on wider screens the header names the columns and the labels are visually hidden.
   */
  protected readonly isMobile = signal(false);

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<MerchantRoleRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(MERCHANT_ROLE_PAGE_SIZE);
  /** Add Role is loading the active routes. */
  protected readonly preparing = signal(false);
  /** Row being opened for Edit or checked / deleted. */
  protected readonly busyRowId = signal<string | null>(null);
  protected readonly busyLabel = signal('');

  // ── Add / Edit modal ────────────────────────────────────────────────────

  protected readonly modalOpen = signal(false);
  protected readonly editingId = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly formError = signal('');
  protected readonly formPending = signal(false);
  /** Rows of the permission matrix (active merchant routes). */
  protected readonly activeRoutes = signal<MerchantRouteOption[]>([]);
  /** Saved permissions of routes that are no longer active (sent back unchanged). */
  private extraPermissions: RoutePermission[] = [];

  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(100)] }),
    desc: new FormControl('', { nonNullable: true, validators: Validators.maxLength(500) }),
    status: new FormControl(true, { nonNullable: true }),
    permissions: new FormArray<AccessGroup>([]),
  });

  private listSubscription: Subscription | null = null;

  constructor() {
    const query = window.matchMedia('(max-width: 767px)');
    this.isMobile.set(query.matches);
    const onChange = (event: MediaQueryListEvent): void => this.isMobile.set(event.matches);
    query.addEventListener('change', onChange);
    this.destroyRef.onDestroy(() => query.removeEventListener('change', onChange));
  }

  ngOnInit(): void {
    this.load();
  }

  // ── List ────────────────────────────────────────────────────────────────

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(this.page(), this.limit())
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
          this.handleError(error, 'Failed to load roles');
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<MerchantRoleRow>): void {
    if (event.action === 'edit') {
      this.openEdit(event.row);
    } else if (event.action === 'delete') {
      this.deleteRole(event.row);
    }
  }

  // ── Add / Edit ──────────────────────────────────────────────────────────

  protected openAdd(): void {
    if (!this.canEdit() || this.preparing()) {
      return;
    }
    this.preparing.set(true);
    this.service
      .activeRoutes()
      .pipe(
        finalize(() => this.preparing.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (routes) => {
          if (routes.length === 0) {
            this.toaster.info('Configure merchant routes first.');
            return;
          }
          this.editingId.set(null);
          this.fillForm({ name: '', desc: '', status: true, permissions: [] }, routes);
          this.openModal();
        },
        error: (error: unknown) => this.handleError(error, 'Failed to load routes'),
      });
  }

  private openEdit(row: MerchantRoleRow): void {
    if (!this.canEdit() || this.busyRowId()) {
      return;
    }
    this.busyRowId.set(row.id);
    this.busyLabel.set('Loading role');
    forkJoin({ routes: this.service.activeRoutes(), role: this.service.findById(row) })
      .pipe(
        finalize(() => this.busyRowId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ routes, role }) => {
          this.editingId.set(row.id);
          this.fillForm(role, routes);
          this.openModal();
        },
        error: (error: unknown) => this.handleError(error, 'Failed to load role data'),
      });
  }

  private fillForm(role: MerchantRole, routes: MerchantRouteOption[]): void {
    const merged = this.service.mergePermissions(routes, role.permissions ?? []);
    this.activeRoutes.set(routes);
    this.extraPermissions = merged.slice(routes.length);
    this.form.controls.permissions.clear();
    merged.slice(0, routes.length).forEach((permission) => {
      this.form.controls.permissions.push(accessGroup(permission.access));
    });
    this.form.patchValue({ name: role.name ?? '', desc: role.desc ?? '', status: role.status !== false });
    this.form.markAsPristine();
    this.form.markAsUntouched();
  }

  private openModal(): void {
    this.formError.set('');
    this.formPending.set(false);
    this.modalOpen.set(true);
  }

  protected accessControl(index: number, key: RouteAccessKey): FormControl<boolean> {
    return this.form.controls.permissions.at(index).controls[key];
  }

  protected save(): void {
    if (this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const routes = this.activeRoutes();
    const permissions: RoutePermission[] = [
      ...value.permissions.map((access, index) => ({ routeId: routes[index]?.routeId ?? '', access })),
      ...this.extraPermissions,
    ].filter((permission) => permission.routeId);
    const body: MerchantRoleSaveRequest = {
      name: value.name.trim(),
      desc: value.desc.trim(),
      status: value.status,
      permissions,
    };
    const editingId = this.editingId();
    const request = editingId ? this.service.update(editingId, body) : this.service.create(body);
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
          this.toaster.success(response.message || (editingId ? 'Role updated' : 'Role created'));
          this.load();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.formPending.set(true);
            return;
          }
          this.formError.set(apiErrorMessage(error, editingId ? 'Failed to update role' : 'Failed to create role'));
        },
      });
  }

  protected onModalClosed(): void {
    this.editingId.set(null);
    this.formError.set('');
    this.formPending.set(false);
  }

  // ── Delete ──────────────────────────────────────────────────────────────

  /** A role held by merchant users cannot be deleted; otherwise confirm, then delete. */
  private deleteRole(row: MerchantRoleRow): void {
    if (!this.canEdit() || this.busyRowId()) {
      return;
    }
    this.busyRowId.set(row.id);
    this.busyLabel.set('Checking role usage');
    this.service
      .usage(row.id)
      .pipe(
        finalize(() => this.busyRowId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (count) => {
          if (count > 0) {
            this.toaster.warning(`Role is in use by ${count} user(s). Cannot delete.`);
            return;
          }
          void this.confirmDelete(row);
        },
        error: (error: unknown) => this.handleError(error, 'Failed to check role usage'),
      });
  }

  private async confirmDelete(row: MerchantRoleRow): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete role',
      message: `Delete the role "${row.name}"? No merchant user holds it.`,
      confirmLabel: 'Delete',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.busyRowId.set(row.id);
    this.busyLabel.set('Deleting role');
    this.service
      .delete(row.id)
      .pipe(
        finalize(() => this.busyRowId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Role deleted');
          this.load();
        },
        error: (error: unknown) => this.handleError(error, 'Failed to delete role'),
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
