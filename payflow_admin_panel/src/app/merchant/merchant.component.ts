import { Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import {
  DEFAULT_PAGE_SIZE,
  Merchant,
  MerchantListQuery,
  MerchantStatus,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../shared/models';
import { ApiService, DialogService, ToasterService, UserService } from '../shared/services';
import { MerchantFormComponent } from './merchant-form/merchant-form.component';
import { MerchantViewComponent } from './merchant-view/merchant-view.component';
import { MerchantService } from './merchant.service';

/** Platform admin: every merchant, its status and settings, and the merchant context switch. */
@Component({
  selector: 'app-merchant',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MerchantFormComponent,
    MerchantViewComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  templateUrl: './merchant.component.html',
  styleUrls: ['./merchant.component.scss'],
})
export class MerchantComponent implements OnInit {
  private readonly service = inject(MerchantService);
  protected readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly router = inject(Router);

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly merchants = signal<Merchant[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly query = signal<MerchantListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });

  protected readonly viewOpen = signal(false);
  protected readonly createOpen = signal(false);
  protected readonly selectedId = signal<string | null>(null);

  protected readonly filters = new FormGroup({
    q: new FormControl('', { nonNullable: true }),
    status: new FormControl<MerchantStatus | null>(null),
  });
  protected readonly statusOptions: SelectOption<MerchantStatus>[] = [
    { value: 'ACTIVE', label: 'Active' },
    { value: 'SUSPENDED', label: 'Suspended' },
  ];

  protected readonly columns: PfTableColumn<Merchant>[] = [
    { key: 'name', label: 'Merchant', subKey: 'slug', sortable: true },
    { key: 'id', label: 'Merchant id', type: 'code', copyable: true, hideOn: 'tablet' },
    { key: 'contactEmail', label: 'Contact', hideOn: 'mobile' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'merchant' },
    { key: 'createdAt', label: 'Created', type: 'date', dateFormat: 'date', sortable: true, hideOn: 'mobile' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];

  protected readonly actions: PfTableAction<Merchant>[] = [
    { id: 'view', label: 'View', icon: 'eye' },
    {
      id: 'switch',
      label: 'Work as this merchant',
      icon: 'log-out',
      hidden: (row) => row.id === this.userService.selectedMerchantId(),
    },
    {
      id: 'suspend',
      label: 'Suspend',
      icon: 'pause',
      tone: 'warning',
      hidden: (row) => row.status === 'SUSPENDED',
    },
    { id: 'activate', label: 'Activate', icon: 'play', hidden: (row) => row.status === 'ACTIVE' },
  ];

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
          this.merchants.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.merchants.set([]);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected apply(): void {
    const { q, status } = this.filters.getRawValue();
    this.query.update((query) => ({
      ...query,
      page: 1,
      q: q.trim() || undefined,
      status: status ?? undefined,
    }));
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ q: '', status: null });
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

  protected open(merchant: Merchant): void {
    this.selectedId.set(merchant.id);
    this.viewOpen.set(true);
  }

  protected onAction(event: PfTableActionEvent<Merchant>): void {
    switch (event.action) {
      case 'view':
        this.open(event.row);
        break;
      case 'switch':
        this.switchTo(event.row);
        break;
      case 'suspend':
      case 'activate':
        void this.changeStatus(event.row, event.action === 'suspend' ? 'SUSPENDED' : 'ACTIVE');
        break;
    }
  }

  /** Makes the merchant the admin's working context, then opens its dashboard. */
  protected switchTo(merchant: Merchant): void {
    this.userService.selectMerchant(merchant.id);
    this.userService.loadMerchants().subscribe();
    this.toaster.info(`You are now working in ${merchant.name}.`, { title: 'Merchant context' });
    void this.router.navigate(['/dashboard']);
  }

  protected onChanged(merchant: Merchant): void {
    this.merchants.update((list) => list.map((item) => (item.id === merchant.id ? merchant : item)));
    // Keep the top bar selector (names, suspended marker) in step.
    this.userService.loadMerchants().subscribe();
  }

  protected onCreated(merchant: Merchant): void {
    this.userService.loadMerchants().subscribe();
    this.load();
    this.selectedId.set(merchant.id);
    this.viewOpen.set(true);
  }

  private async changeStatus(merchant: Merchant, status: MerchantStatus): Promise<void> {
    const suspend = status === 'SUSPENDED';
    const confirmed = await this.dialog.confirm({
      title: `${suspend ? 'Suspend' : 'Activate'} ${merchant.name}`,
      message: suspend
        ? 'Its users are signed out and its API keys stop working at once. Payments in progress are not cancelled.'
        : 'Its users can sign in again and its API keys work again.',
      confirmLabel: suspend ? 'Suspend merchant' : 'Activate merchant',
      tone: suspend ? 'warning' : 'primary',
    });
    if (!confirmed) {
      return;
    }
    this.service.setStatus(merchant.id, status).subscribe({
      next: (response) => {
        this.toaster.success(response.message || `${merchant.name} updated`);
        this.onChanged(response.data);
      },
    });
  }
}
