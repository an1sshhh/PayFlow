import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import {
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
  User,
  UserListQuery,
  UserRole,
  UserStatus,
} from '../shared/models';
import { DatePipe } from '../shared/pipes';
import { ApiService, DialogService, ToasterService, UserService } from '../shared/services';
import { UserFormComponent, UserFormMode } from './user-form/user-form.component';
import { UserManagementService } from './user-management.service';

/** Users of the merchant (merchant users) or of the whole platform (staff): invite, role, status. */
@Component({
  selector: 'app-user-management',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    UserFormComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './user-management.component.html',
  styleUrls: ['./user-management.component.scss'],
})
export class UserManagementComponent implements OnInit {
  private readonly service = inject(UserManagementService);
  private readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.users);
  protected readonly isStaff = this.userService.isStaff;
  protected readonly isSuperAdmin = this.userService.isSuperAdmin;
  protected readonly allMerchants = this.userService.isAllMerchants;
  protected readonly currentUserId = computed(() => this.userService.user()?.id ?? null);

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly users = signal<User[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly query = signal<UserListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });

  protected readonly formOpen = signal(false);
  protected readonly formMode = signal<UserFormMode>('create');
  protected readonly formUser = signal<User | null>(null);

  protected readonly filters = new FormGroup({
    q: new FormControl('', { nonNullable: true }),
    role: new FormControl<UserRole | null>(null),
    status: new FormControl<UserStatus | null>(null),
  });
  protected readonly roleOptions = this.service.roleOptions(true);
  protected readonly statusOptions = this.service.statusOptions();

  protected readonly columns = computed<PfTableColumn<User>[]>(() => [
    { key: 'name', label: 'User', sortable: true },
    { key: 'role', label: 'Role', type: 'badge', badgeDomain: 'role' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'user' },
    ...(this.allMerchants()
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            format: (row: User) => this.merchantName(row),
            hideOn: 'tablet',
          } as PfTableColumn<User>,
        ]
      : []),
    { key: 'lastLoginAt', label: 'Last sign-in', hideOn: 'mobile' },
    { key: 'createdAt', label: 'Added', type: 'date', dateFormat: 'date', sortable: true, hideOn: 'tablet' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ]);

  protected readonly actions: PfTableAction<User>[] = this.canWrite
    ? [
        { id: 'edit', label: 'Edit', icon: 'edit', hidden: (row) => !this.canManage(row) },
        {
          id: 'password',
          label: 'Reset password',
          icon: 'lock',
          hidden: (row) => !this.canManage(row),
        },
        {
          id: 'disable',
          label: 'Deactivate',
          icon: 'pause',
          tone: 'warning',
          hidden: (row) => !this.canManage(row) || row.status === 'DISABLED',
        },
        {
          id: 'enable',
          label: 'Activate',
          icon: 'play',
          hidden: (row) => !this.canManage(row) || row.status === 'ACTIVE',
        },
        {
          id: 'delete',
          label: 'Delete',
          icon: 'trash',
          tone: 'warning',
          hidden: (row) => !this.canManage(row),
        },
      ]
    : [];

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .list(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.users.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.users.set([]);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected apply(): void {
    const { q, role, status } = this.filters.getRawValue();
    this.query.update((query) => ({
      ...query,
      page: 1,
      q: q.trim() || undefined,
      role: role ?? undefined,
      status: status ?? undefined,
    }));
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ q: '', role: null, status: null });
    this.apply();
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.query.update((query) => ({ ...query, sort, page: 1 }));
    this.load();
  }

  protected invite(): void {
    this.openForm('create', null);
  }

  protected onAction(event: PfTableActionEvent<User>): void {
    const user = event.row;
    switch (event.action) {
      case 'edit':
        this.openForm('edit', user);
        break;
      case 'password':
        this.openForm('password', user);
        break;
      case 'disable':
      case 'enable':
        void this.setStatus(user, event.action === 'disable' ? 'DISABLED' : 'ACTIVE');
        break;
      case 'delete':
        void this.delete(user);
        break;
    }
  }

  /** Nobody changes themselves; only a Super Admin touches staff users. */
  protected canManage(user: User): boolean {
    if (!this.canWrite || user.id === this.currentUserId()) {
      return false;
    }
    return user.role === 'merchant' || this.isSuperAdmin();
  }

  protected isSelf(user: User): boolean {
    return user.id === this.currentUserId();
  }

  private merchantName(user: User): string {
    if (!user.merchantId) {
      return 'Platform';
    }
    return (
      this.userService.merchants().find((merchant) => merchant.id === user.merchantId)?.name ??
      user.merchantId
    );
  }

  private openForm(mode: UserFormMode, user: User | null): void {
    this.formMode.set(mode);
    this.formUser.set(user);
    this.formOpen.set(true);
  }

  private async setStatus(user: User, status: UserStatus): Promise<void> {
    const disable = status === 'DISABLED';
    const confirmed = await this.dialog.confirm({
      title: `${disable ? 'Deactivate' : 'Activate'} ${user.name}`,
      message: disable
        ? `${user.email} is signed out everywhere and cannot sign in until reactivated.`
        : `${user.email} can sign in again with their current password.`,
      confirmLabel: disable ? 'Deactivate' : 'Activate',
      tone: disable ? 'warning' : 'primary',
    });
    if (!confirmed) {
      return;
    }
    this.service.update(user.id, { status }, false).subscribe({
      next: (response) => {
        this.toaster.success(response.message || 'User updated');
        this.load();
      },
    });
  }

  private async delete(user: User): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: `Delete ${user.name}`,
      message: `${user.email} loses access for good. Their past activity stays in the activity log.`,
      confirmLabel: 'Delete user',
      tone: 'warning',
      icon: 'trash',
    });
    if (!confirmed) {
      return;
    }
    this.service.remove(user.id).subscribe({
      next: (response) => {
        this.toaster.success(response.message || 'User deleted');
        this.load();
      },
    });
  }
}
