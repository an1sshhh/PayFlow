import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfChipComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, applyServerIssues, isApiPending, revealErrors } from '../shared/utils';
import { AdminMenuRow, AdminMenuSaveRequest } from './admin-menu.models';
import {
  ADMIN_MENU_ACTIONS_COLUMN,
  ADMIN_MENU_COLUMNS,
  ADMIN_MENU_DEFAULT_PERMISSIONS,
  ADMIN_MENU_PAGE_SIZE,
  AdminMenuService,
  isDuplicateMenuId,
} from './admin-menu.service';

const DUPLICATE_MENU_ID = 'Menu ID already exists';

/**
 * Masters > Admin Menu: the admin panel's menu registry (label, route, parent, icon, order,
 * available permissions, status) with Add Entry and Edit.
 */
@Component({
  selector: 'app-admin-menu',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfChipComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTableComponent,
  ],
  templateUrl: './admin-menu.component.html',
  styleUrls: ['./admin-menu.component.scss'],
})
export class AdminMenuComponent implements OnInit {
  private readonly service = inject(AdminMenuService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.adminMenu, 'Edit'));

  protected readonly columns = computed<PfTableColumn<AdminMenuRow>[]>(() =>
    this.canEdit() ? [...ADMIN_MENU_COLUMNS, ADMIN_MENU_ACTIONS_COLUMN] : ADMIN_MENU_COLUMNS,
  );
  protected readonly actions: PfTableAction<AdminMenuRow>[] = [{ id: 'edit', label: 'Edit', icon: 'edit' }];

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<AdminMenuRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(ADMIN_MENU_PAGE_SIZE);

  // ── Add / Edit modal ────────────────────────────────────────────────────

  protected readonly modalOpen = signal(false);
  protected readonly editing = signal<AdminMenuRow | null>(null);
  protected readonly saving = signal(false);
  protected readonly formError = signal('');
  protected readonly formPending = signal(false);
  protected readonly parentLoading = signal(false);
  private readonly parentOptionList = signal<SelectOption[]>([]);
  /** Parent picker options, plus the edited entry's parent when the list does not hold it. */
  protected readonly parentOptions = computed<SelectOption[]>(() => {
    const options = this.parentOptionList();
    const current = this.editing()?.record.parentMenuId;
    const ownId = this.editing()?.menuId;
    const list = options.filter((option) => option.value !== ownId);
    return current && !list.some((option) => option.value === current)
      ? [...list, { value: current, label: current }]
      : list;
  });
  protected readonly permissions = signal<string[]>([...ADMIN_MENU_DEFAULT_PERMISSIONS]);

  protected readonly form = new FormGroup({
    menuId: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(100)] }),
    label: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(150)] }),
    route: new FormControl('', { nonNullable: true, validators: Validators.maxLength(200) }),
    parentMenuId: new FormControl<string | null>(null),
    icon: new FormControl('', { nonNullable: true, validators: Validators.maxLength(300) }),
    order: new FormControl<number | null>(0, Validators.required),
    status: new FormControl(true, { nonNullable: true }),
  });
  protected readonly newPermission = new FormControl('', { nonNullable: true, validators: Validators.maxLength(50) });
  protected readonly newPermissionValue = signal('');

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.newPermission.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => this.newPermissionValue.set(value));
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
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load menu entries'));
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<AdminMenuRow>): void {
    if (event.action === 'edit') {
      this.openEdit(event.row);
    }
  }

  // ── Add / Edit ──────────────────────────────────────────────────────────

  protected openAdd(): void {
    if (!this.canEdit()) {
      return;
    }
    this.editing.set(null);
    this.form.reset({ menuId: '', label: '', route: '', parentMenuId: null, icon: '', order: 0, status: true });
    this.form.controls.menuId.enable();
    this.permissions.set([...ADMIN_MENU_DEFAULT_PERMISSIONS]);
    this.prepareModal();
  }

  private openEdit(row: AdminMenuRow): void {
    if (!this.canEdit()) {
      return;
    }
    const record = row.record;
    this.editing.set(row);
    this.form.reset({
      menuId: record.menuId ?? '',
      label: record.label ?? '',
      route: record.route ?? '',
      parentMenuId: record.parentMenuId ?? null,
      icon: record.icon ?? '',
      order: Number(record.order ?? 0),
      status: record.status !== false,
    });
    this.form.controls.menuId.disable();
    this.permissions.set([...(record.availablePermissions ?? [])]);
    this.prepareModal();
  }

  private prepareModal(): void {
    this.formError.set('');
    this.formPending.set(false);
    this.newPermission.reset('');
    this.loadParentOptions();
    this.modalOpen.set(true);
  }

  private loadParentOptions(): void {
    this.parentLoading.set(true);
    this.service
      .parentOptions()
      .pipe(
        finalize(() => this.parentLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (options) => this.parentOptionList.set(options),
        // The parent picker stays empty; the page banner already tells when the API is pending.
        error: () => this.parentOptionList.set([]),
      });
  }

  protected addPermission(): void {
    const permission = this.newPermission.value.trim();
    if (!permission || this.newPermission.invalid) {
      return;
    }
    if (!this.permissions().includes(permission)) {
      this.permissions.update((list) => [...list, permission]);
    }
    this.newPermission.reset('');
  }

  protected removePermission(permission: string): void {
    this.permissions.update((list) => list.filter((item) => item !== permission));
  }

  protected save(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const body: AdminMenuSaveRequest = {
      menuId: value.menuId.trim(),
      label: value.label.trim(),
      route: value.route.trim(),
      icon: value.icon.trim(),
      parentMenuId: value.parentMenuId || null,
      order: Number(value.order ?? 0),
      availablePermissions: this.permissions(),
      status: value.status,
    };
    const editing = this.editing();
    const request = editing ? this.service.update(editing.id, body) : this.service.create(body);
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
          this.toaster.success(response.message || (editing ? 'Menu entry updated' : 'Menu entry created'));
          this.load();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.formPending.set(true);
            return;
          }
          const apiError = ApiService.toApiError(error);
          if (apiError.issues?.length) {
            const unmatched = applyServerIssues(this.form, apiError.issues);
            if (unmatched.length === 0) {
              return;
            }
          }
          if (!editing && isDuplicateMenuId(apiError.status, apiError.message)) {
            this.form.controls.menuId.setErrors({ server: DUPLICATE_MENU_ID });
            this.form.controls.menuId.markAsTouched();
            return;
          }
          this.formError.set(apiErrorMessage(error, editing ? 'Failed to update entry' : 'Failed to create entry'));
        },
      });
  }

  protected onModalClosed(): void {
    this.editing.set(null);
    this.formError.set('');
    this.formPending.set(false);
    this.newPermission.reset('');
  }
}
