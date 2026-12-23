import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfBadgeComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfModalComponent,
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
  ROLE_LABELS,
  USER_STATUS_LABELS,
  PageChangeEvent,
  Pagination,
  User,
  UserRole,
  UserStatus,
} from '../shared/models';
import { DatePipe } from '../shared/pipes';
import {
  DialogService,
  SimpleAccessService,
  ToasterService,
  UserService,
} from '../shared/services';
import { AddUserComponent } from './components/add-user/add-user.component';
import { ResetPasswordComponent } from './components/reset-password/reset-password.component';
import { UserManagementService } from './user-management.service';
import { DeletedUser, UserStatusFilter, restoreConfirmation } from './user-management.models';
import {
  apiErrorMessage,
  isApiPending,
  NO_PERMISSION_MESSAGES,
  USER_PAGE_SIZE,
  USER_PAGE_SIZE_OPTIONS,
  canManageUser,
  deleteConfirmation,
  deleteOutcome,
  pageAfterDelete,
  UserSavedEvent,
} from '../shared/utils';

/** Masters > User Management: the staff users (Super Admins and Admins) of the panel. */
@Component({
  selector: 'app-user-management',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    AddUserComponent,
    ResetPasswordComponent,
    PfApiPendingBannerComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfModalComponent,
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
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly title = 'User management';
  protected readonly pageSizeOptions = USER_PAGE_SIZE_OPTIONS;
  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.users, 'Edit'),
  );
  protected readonly canDelete = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.users, 'Delete'),
  );
  protected readonly currentUserId = computed(() => this.userService.user()?.id ?? null);

  protected readonly loading = signal(false);
  protected readonly users = signal<User[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(USER_PAGE_SIZE);
  private readonly search = signal('');
  /** The last load ran with a status or search filter (picks the empty-table copy). */
  protected readonly hasFilters = signal(false);

  protected readonly statusFilter = new FormControl<UserStatusFilter | null>(null);
  protected readonly nameSearch = new FormControl('', { nonNullable: true });
  protected readonly emailSearch = new FormControl('', { nonNullable: true });
  protected readonly statusOptions = this.service.statusFilterOptions();

  // "Deleted" status: soft-deleted users with Restore (planned endpoints)
  protected readonly showingDeleted = signal(false);
  protected readonly deletedUsers = signal<DeletedUser[]>([]);
  protected readonly restoring = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly selectableDeleted = computed(() =>
    this.deletedUsers().filter((user) => this.canManage(user)),
  );
  protected readonly allDeletedSelected = computed(
    () =>
      this.selectableDeleted().length > 0 &&
      this.selectableDeleted().every((user) => this.selectedIds().has(user.id)),
  );

  // Row selection (bulk delete)
  protected readonly selectedIds = signal<ReadonlySet<string>>(new Set());
  protected readonly selectableUsers = computed(() =>
    this.users().filter((user) => this.canManage(user)),
  );
  protected readonly selectedUsers = computed(() =>
    this.users().filter((user) => this.selectedIds().has(user.id)),
  );
  protected readonly allSelected = computed(
    () =>
      this.selectableUsers().length > 0 &&
      this.selectableUsers().every((user) => this.selectedIds().has(user.id)),
  );
  protected readonly deleting = signal(false);

  // Add / edit modal
  protected readonly userModalOpen = signal(false);
  protected readonly editMode = signal(false);
  protected readonly editUserId = signal<string | null>(null);
  protected readonly userSaving = signal(false);

  // Reset password modal
  protected readonly resetOpen = signal(false);
  protected readonly resetUser = signal<User | null>(null);

  protected readonly columns = computed<PfTableColumn<User>[]>(() => [
    ...(this.canDelete() ? [{ key: 'select', label: '', width: '44px' }] : []),
    { key: 'name', label: 'Name' },
    { key: 'email', label: 'Email', hideOn: 'mobile' },
    { key: 'role', label: 'Role', hideOn: 'mobile' },
    { key: 'status', label: 'Status' },
    { key: 'lastLoginAt', label: 'Last sign-in', hideOn: 'tablet' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ]);

  protected readonly actions = computed<PfTableAction<User>[]>(() => {
    const canDelete = this.canDelete();
    return [
      { id: 'edit', label: 'Edit', icon: 'edit', hidden: (row) => !this.canManage(row) },
      {
        id: 'password',
        label: 'Reset password',
        icon: 'lock',
        hidden: (row) => !this.canManage(row),
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: 'trash',
        tone: 'warning',
        hidden: (row) => !canDelete || !this.canManage(row),
      },
    ];
  });

  protected readonly deletedColumns = computed<PfTableColumn<DeletedUser>[]>(() => [
    ...(this.canDelete() ? [{ key: 'select', label: '', width: '44px' }] : []),
    { key: 'name', label: 'Name' },
    { key: 'email', label: 'Email', hideOn: 'mobile' },
    { key: 'role', label: 'Role', hideOn: 'mobile' },
    { key: 'status', label: 'Status' },
    {
      key: 'deletedAt',
      label: 'Deleted on',
      type: 'date',
      hideOn: 'tablet',
    },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ]);

  protected readonly deletedActions = computed<PfTableAction<DeletedUser>[]>(() => {
    const canDelete = this.canDelete();
    return [
      {
        id: 'restore',
        label: 'Restore',
        icon: 'refresh',
        hidden: (row) => !canDelete || !this.canManage(row),
      },
    ];
  });

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    const status = this.statusFilter.value;
    this.hasFilters.set(!!status || !!this.search());
    this.showingDeleted.set(status === 'DELETED');
    this.apiPending.set(false);
    if (status === 'DELETED') {
      this.loadDeleted();
      return;
    }
    this.loading.set(true);
    this.listSubscription = this.service
      .listStaff({
        page: this.page(),
        limit: this.limit(),
        status,
        search: this.search(),
      })
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.users.set(response.data ?? []);
          this.pagination.set(response.pagination ?? null);
          this.selectedIds.set(new Set());
        },
        error: () => {
          this.users.set([]);
          this.pagination.set(null);
          this.selectedIds.set(new Set());
        },
      });
  }

  /** Status "Deleted": the soft-deleted staff users (planned endpoint). */
  private loadDeleted(): void {
    this.loading.set(true);
    this.listSubscription = this.service
      .listDeleted({ page: this.page(), limit: this.limit(), search: this.search() })
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.deletedUsers.set(response.data ?? []);
          this.pagination.set(response.pagination ?? null);
          this.selectedIds.set(new Set());
        },
        error: (error: unknown) => {
          this.deletedUsers.set([]);
          this.pagination.set(null);
          this.selectedIds.set(new Set());
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }

  protected onStatusChange(): void {
    this.page.set(1);
    this.load();
  }

  /** Both bars send `q`: the one used last wins and the other is cleared. */
  protected onNameSearch(term: string): void {
    this.emailSearch.setValue('', { emitEvent: false });
    this.runSearch(term);
  }

  protected onEmailSearch(term: string): void {
    this.nameSearch.setValue('', { emitEvent: false });
    this.runSearch(term);
  }

  protected resetFilters(): void {
    this.statusFilter.setValue(null, { emitEvent: false });
    this.nameSearch.setValue('', { emitEvent: false });
    this.emailSearch.setValue('', { emitEvent: false });
    this.search.set('');
    this.page.set(1);
    this.limit.set(USER_PAGE_SIZE);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected addUser(): void {
    if (!this.canEdit()) {
      this.toaster.error(NO_PERMISSION_MESSAGES.create);
      return;
    }
    this.editMode.set(false);
    this.editUserId.set(null);
    this.userModalOpen.set(true);
  }

  protected onAction(event: PfTableActionEvent<User>): void {
    switch (event.action) {
      case 'edit':
        this.editUser(event.row);
        break;
      case 'password':
        this.openResetPassword(event.row);
        break;
      case 'delete':
        void this.confirmDelete([event.row]);
        break;
    }
  }

  protected onDeletedAction(event: PfTableActionEvent<DeletedUser>): void {
    if (event.action === 'restore') {
      void this.confirmRestore([event.row]);
    }
  }

  protected bulkRestore(): void {
    const users = this.deletedUsers().filter((user) => this.selectedIds().has(user.id));
    if (users.length) {
      void this.confirmRestore(users);
    }
  }

  protected toggleAllDeleted(selected: boolean): void {
    this.selectedIds.set(new Set(selected ? this.selectableDeleted().map((user) => user.id) : []));
  }

  protected bulkDelete(): void {
    const users = this.selectedUsers();
    if (users.length) {
      void this.confirmDelete(users);
    }
  }

  protected onUserAdded(event: UserSavedEvent): void {
    if (!event.status) {
      this.toaster.error(event.message);
      return;
    }
    if (event.warning) {
      this.toaster.warning(event.message);
    } else {
      this.toaster.success(event.message);
    }
    this.userSaving.set(false);
    this.closeUserModal();
    this.load();
  }

  protected closeUserModal(): void {
    this.userModalOpen.set(false);
    this.editMode.set(false);
    this.editUserId.set(null);
  }

  protected canManage(user: User): boolean {
    return canManageUser(user, this.currentUserId(), this.userService.isSuperAdmin());
  }

  protected isSelf(user: User): boolean {
    return user.id === this.currentUserId();
  }

  protected isSelected(user: User): boolean {
    return this.selectedIds().has(user.id);
  }

  protected toggleRow(user: User, selected: boolean): void {
    const next = new Set(this.selectedIds());
    if (selected) {
      next.add(user.id);
    } else {
      next.delete(user.id);
    }
    this.selectedIds.set(next);
  }

  protected toggleAll(selected: boolean): void {
    this.selectedIds.set(new Set(selected ? this.selectableUsers().map((user) => user.id) : []));
  }

  protected roleLabel(role: UserRole): string {
    return ROLE_LABELS[role] ?? role;
  }

  protected statusLabel(status: UserStatus): string {
    return USER_STATUS_LABELS[status] ?? status;
  }

  private async confirmRestore(users: readonly User[]): Promise<void> {
    if (!this.canDelete()) {
      this.toaster.error(
        'You do not have permission to restore users. Please contact your administrator for access.',
      );
      return;
    }
    const targets = users.filter((user) => this.canManage(user));
    if (!targets.length || this.restoring()) {
      return;
    }
    const { title, message } = restoreConfirmation(targets);
    const confirmed = await this.dialog.confirm({
      title,
      message,
      confirmLabel: 'Yes',
      cancelLabel: 'No',
      tone: 'primary',
      icon: 'refresh',
    });
    if (!confirmed) {
      return;
    }
    const rowsOnPage = this.deletedUsers().length;
    this.restoring.set(true);
    this.service
      .restoreMany(targets.map((user) => user.id))
      .pipe(
        finalize(() => this.restoring.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'User(s) restored successfully.');
          this.page.set(pageAfterDelete(this.page(), rowsOnPage, targets.length));
          this.load();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to restore user(s).'));
        },
      });
  }

  private runSearch(term: string): void {
    this.search.set(term.trim());
    this.page.set(1);
    this.load();
  }

  private editUser(user: User): void {
    if (!this.canEdit()) {
      this.toaster.error(NO_PERMISSION_MESSAGES.edit);
      return;
    }
    this.editMode.set(true);
    this.editUserId.set(user.id);
    this.userModalOpen.set(true);
  }

  private openResetPassword(user: User): void {
    if (!this.canEdit()) {
      this.toaster.error(NO_PERMISSION_MESSAGES.edit);
      return;
    }
    this.resetUser.set(user);
    this.resetOpen.set(true);
  }

  private async confirmDelete(users: readonly User[]): Promise<void> {
    if (!this.canDelete()) {
      this.toaster.error(NO_PERMISSION_MESSAGES.delete);
      return;
    }
    const targets = users.filter((user) => this.canManage(user));
    if (!targets.length || this.deleting()) {
      return;
    }
    const { title, message } = deleteConfirmation(targets);
    const confirmed = await this.dialog.confirm({
      title,
      message,
      confirmLabel: 'Yes',
      cancelLabel: 'No',
      tone: 'warning',
      icon: 'trash',
    });
    if (!confirmed) {
      return;
    }
    const rowsOnPage = this.users().length;
    this.deleting.set(true);
    this.service
      .removeMany(targets.map((user) => user.id))
      .pipe(
        finalize(() => this.deleting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((result) => {
        const outcome = deleteOutcome(result);
        this.toaster[outcome.type](outcome.message);
        this.page.set(pageAfterDelete(this.page(), rowsOnPage, result.deleted.length));
        this.load();
      });
  }
}
