import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfBadgeComponent,
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import {
  ApiKey,
  ApiKeyListQuery,
  ApiKeyStatus,
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../shared/models';
import { DatePipe } from '../shared/pipes';
import { ApiService, DialogService, ToasterService, UserService } from '../shared/services';
import { ApiKeyFormComponent, ApiKeyFormMode } from './api-key-form/api-key-form.component';
import { ApiKeysService } from './api-keys.service';

/** API keys of the merchant: list, create (secret shown once), rotate and revoke. */
@Component({
  selector: 'app-api-keys',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    ApiKeyFormComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './api-keys.component.html',
  styleUrls: ['./api-keys.component.scss'],
})
export class ApiKeysComponent implements OnInit {
  protected readonly service = inject(ApiKeysService);
  private readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.apiKeys);
  protected readonly allMerchants = this.userService.isAllMerchants;

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly keys = signal<ApiKey[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly query = signal<ApiKeyListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly activeCount = computed(
    () => this.keys().filter((key) => this.service.displayStatus(key) === 'ACTIVE').length,
  );

  protected readonly formOpen = signal(false);
  protected readonly formMode = signal<ApiKeyFormMode>('create');
  protected readonly formKey = signal<ApiKey | null>(null);

  protected readonly filters = new FormGroup({
    status: new FormControl<ApiKeyStatus | null>(null),
  });
  protected readonly statusOptions: SelectOption<ApiKeyStatus>[] = [
    { value: 'ACTIVE', label: 'Active' },
    { value: 'REVOKED', label: 'Revoked' },
  ];

  protected readonly columns = computed<PfTableColumn<ApiKey>[]>(() => [
    { key: 'name', label: 'Name', sortable: true },
    { key: 'prefix', label: 'Key' },
    ...(this.allMerchants()
      ? [{ key: 'merchantId', label: 'Merchant', type: 'code', hideOn: 'tablet' } as PfTableColumn<ApiKey>]
      : []),
    { key: 'status', label: 'Status' },
    {
      key: 'expiresAt',
      label: 'Expires',
      type: 'date',
      dateFormat: 'date',
      emptyText: 'Never',
      hideOn: 'mobile',
    },
    { key: 'lastUsedAt', label: 'Last used', sortable: true, hideOn: 'mobile' },
    { key: 'createdAt', label: 'Created', type: 'date', sortable: true, hideOn: 'tablet' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ]);

  protected readonly actions: PfTableAction<ApiKey>[] = this.canWrite
    ? [
        {
          id: 'rotate',
          label: 'Rotate',
          icon: 'refresh',
          hidden: (row) => this.service.displayStatus(row) !== 'ACTIVE',
        },
        {
          id: 'revoke',
          label: 'Revoke',
          icon: 'close',
          tone: 'warning',
          hidden: (row) => row.status === 'REVOKED',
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
          this.keys.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.keys.set([]);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected apply(): void {
    const { status } = this.filters.getRawValue();
    this.query.update((query) => ({ ...query, page: 1, status: status ?? undefined }));
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.query.update((query) => ({ ...query, sort, page: 1 }));
    this.load();
  }

  protected create(): void {
    this.formMode.set('create');
    this.formKey.set(null);
    this.formOpen.set(true);
  }

  protected onAction(event: PfTableActionEvent<ApiKey>): void {
    if (event.action === 'rotate') {
      this.formMode.set('rotate');
      this.formKey.set(event.row);
      this.formOpen.set(true);
    } else if (event.action === 'revoke') {
      void this.revoke(event.row);
    }
  }

  private async revoke(key: ApiKey): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: `Revoke "${key.name}"`,
      message: `Requests signed with ${this.service.maskedKey(key)} fail at once. This cannot be undone.`,
      confirmLabel: 'Revoke key',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.service.revoke(key.id).subscribe({
      next: (response) => {
        this.toaster.success(response.message || 'API key revoked');
        this.load();
      },
    });
  }
}
