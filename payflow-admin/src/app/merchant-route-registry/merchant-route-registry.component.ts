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
  PfSpinnerComponent,
  PfSwitchComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination, SelectOption } from '../shared/models';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import { MerchantRoute, MerchantRouteRow, MerchantRouteSaveRequest } from './merchant-route-registry.models';
import {
  DUPLICATE_ROUTE_ID,
  MERCHANT_ROUTE_ACTIONS_COLUMN,
  MERCHANT_ROUTE_COLUMNS,
  MERCHANT_ROUTE_DEFAULT_PERMISSIONS,
  MERCHANT_ROUTE_PAGE_SIZE,
  MerchantRouteRegistryService,
} from './merchant-route-registry.service';

/**
 * Masters > Merchant Routes: the merchant panel's route registry (title, path, parent, order,
 * available permissions, status) with Add Route and Edit.
 */
@Component({
  selector: 'app-merchant-route-registry',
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
    PfSpinnerComponent,
    PfSwitchComponent,
    PfTableComponent,
  ],
  templateUrl: './merchant-route-registry.component.html',
  styleUrls: ['./merchant-route-registry.component.scss'],
})
export class MerchantRouteRegistryComponent implements OnInit {
  private readonly service = inject(MerchantRouteRegistryService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.merchantRoutes, 'Edit'));

  protected readonly columns = computed<PfTableColumn<MerchantRouteRow>[]>(() =>
    this.canEdit() ? [...MERCHANT_ROUTE_COLUMNS, MERCHANT_ROUTE_ACTIONS_COLUMN] : MERCHANT_ROUTE_COLUMNS,
  );
  protected readonly actions: PfTableAction<MerchantRouteRow>[] = [{ id: 'edit', label: 'Edit', icon: 'edit' }];

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<MerchantRouteRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(MERCHANT_ROUTE_PAGE_SIZE);
  /** Row whose record is being fetched for Edit. */
  protected readonly openingId = signal<string | null>(null);

  // ── Add / Edit modal ────────────────────────────────────────────────────

  protected readonly modalOpen = signal(false);
  protected readonly editing = signal<MerchantRoute | null>(null);
  private readonly editingId = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly formError = signal('');
  protected readonly formPending = signal(false);
  protected readonly parentLoading = signal(false);
  private readonly topLevelOptions = signal<SelectOption[]>([]);
  /** Parent picker: top-level routes (never the route itself), plus the current parent when missing. */
  protected readonly parentOptions = computed<SelectOption[]>(() => {
    const editing = this.editing();
    const list = this.topLevelOptions().filter((option) => option.value !== editing?.routeId);
    const current = editing?.parentRouteId;
    return current && !list.some((option) => option.value === current)
      ? [...list, { value: current, label: current }]
      : list;
  });
  protected readonly permissions = signal<string[]>([...MERCHANT_ROUTE_DEFAULT_PERMISSIONS]);

  protected readonly form = new FormGroup({
    routeId: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(100)] }),
    title: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(150)] }),
    page: new FormControl('/', { nonNullable: true, validators: [Validators.required, Validators.maxLength(200)] }),
    parentRouteId: new FormControl<string | null>(null),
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
          this.toaster.error(apiErrorMessage(error, 'Failed to load merchant routes'));
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<MerchantRouteRow>): void {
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
    this.editingId.set(null);
    this.form.reset({ routeId: '', title: '', page: '/', parentRouteId: null, order: 0, status: true });
    this.form.controls.routeId.enable();
    this.permissions.set([...MERCHANT_ROUTE_DEFAULT_PERMISSIONS]);
    this.prepareModal();
  }

  /** Loads the full record (`base/find/data/byid`) before the Edit modal opens. */
  private openEdit(row: MerchantRouteRow): void {
    if (!this.canEdit() || this.openingId()) {
      return;
    }
    this.openingId.set(row.id);
    this.service
      .findById(row)
      .pipe(
        finalize(() => this.openingId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (record) => {
          this.editing.set(record);
          this.editingId.set(row.id);
          this.form.reset({
            routeId: record.routeId ?? '',
            title: record.title ?? '',
            page: record.page ?? '',
            parentRouteId: record.parentRouteId ?? null,
            order: Number(record.order ?? 0),
            status: record.status !== false,
          });
          this.form.controls.routeId.disable();
          this.permissions.set([...(record.availablePermissions ?? [])]);
          this.prepareModal();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load route data'));
        },
      });
  }

  private prepareModal(): void {
    this.formError.set('');
    this.formPending.set(false);
    this.newPermission.reset('');
    this.loadTopLevelRoutes();
    this.modalOpen.set(true);
  }

  private loadTopLevelRoutes(): void {
    this.parentLoading.set(true);
    this.service
      .topLevelOptions()
      .pipe(
        finalize(() => this.parentLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (options) => this.topLevelOptions.set(options),
        error: () => this.topLevelOptions.set([]),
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
    if (this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const editingId = this.editingId();
    const routeId = value.routeId.trim();
    if (!editingId && this.service.isDuplicateRouteId(this.rows(), routeId)) {
      this.form.controls.routeId.setErrors({ server: DUPLICATE_ROUTE_ID });
      this.form.controls.routeId.markAsTouched();
      return;
    }
    const body: MerchantRouteSaveRequest = {
      routeId,
      title: value.title.trim(),
      page: value.page.trim(),
      parentRouteId: value.parentRouteId || null,
      order: Number(value.order ?? 0),
      status: value.status,
      availablePermissions: this.permissions(),
    };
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
          this.toaster.success(response.message || (editingId ? 'Route saved successfully' : 'Route created successfully'));
          this.load();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.formPending.set(true);
            return;
          }
          this.formError.set(apiErrorMessage(error, editingId ? 'Failed to save route' : 'Failed to create route'));
        },
      });
  }

  protected onModalClosed(): void {
    this.editing.set(null);
    this.editingId.set(null);
    this.formError.set('');
    this.formPending.set(false);
    this.newPermission.reset('');
  }
}
