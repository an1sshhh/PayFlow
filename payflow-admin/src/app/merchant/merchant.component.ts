import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Observable, Subscription, merge, of } from 'rxjs';
import { catchError, debounceTime, finalize, map } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfChipComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { Merchant, MerchantListQuery, PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService, ToasterService, UserService } from '../shared/services';
import { MerchantStatusFilter } from './merchant.models';
import { MERCHANT_PAGE_SIZE, MerchantService } from './merchant.service';

/** Merchant Management > Merchant List: search, status filter, edit and the merchant context. */
@Component({
  selector: 'app-merchant',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfChipComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfTableComponent,
  ],
  templateUrl: './merchant.component.html',
  styleUrls: ['./merchant.component.scss'],
})
export class MerchantComponent implements OnInit {
  private readonly service = inject(MerchantService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly userService = inject(UserService);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.merchants, 'Edit'),
  );

  protected readonly loading = signal(false);
  protected readonly merchants = signal<Merchant[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly status = signal<MerchantStatusFilter>('ALL');

  protected readonly midFilter = new FormControl('', { nonNullable: true });
  protected readonly nameFilter = new FormControl('', { nonNullable: true });

  protected readonly statusChips: { value: MerchantStatusFilter; label: string }[] = [
    { value: 'ALL', label: 'All' },
    { value: 'ACTIVE', label: 'Active' },
    { value: 'SUSPENDED', label: 'Suspended' },
  ];

  protected readonly columns: PfTableColumn<Merchant>[] = [
    { key: 'id', label: 'MID', type: 'code', copyable: true },
    { key: 'name', label: 'Name', subKey: 'slug' },
    { key: 'contactEmail', label: 'Contact', hideOn: 'mobile' },
    {
      key: 'settings.defaultCurrency',
      label: 'Currency',
      hideOn: 'mobile',
      format: (row) => row.settings?.defaultCurrency ?? '-',
    },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'merchant' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];

  protected readonly actions = computed<PfTableAction<Merchant>[]>(() => [
    this.canEdit()
      ? { id: 'edit', label: 'Edit', icon: 'edit' }
      : { id: 'view', label: 'View', icon: 'eye' },
    {
      id: 'switch',
      label: 'Work as this merchant',
      icon: 'log-out',
      hidden: (row) => row.id === this.userService.selectedMerchantId(),
    },
  ]);

  private request: Subscription | null = null;

  ngOnInit(): void {
    merge(this.midFilter.valueChanges, this.nameFilter.valueChanges)
      .pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.page.set(1);
        this.load();
      });
    this.load();
  }

  protected load(): void {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.request = this.fetch()
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe((result) => {
        this.merchants.set(result.rows);
        this.pagination.set(result.rows.length ? result.pagination : null);
      });
  }

  protected setStatus(status: MerchantStatusFilter): void {
    if (this.status() === status) {
      return;
    }
    this.status.set(status);
    this.page.set(1);
    this.load();
  }

  protected resetFilters(): void {
    this.midFilter.setValue('', { emitEvent: false });
    this.nameFilter.setValue('', { emitEvent: false });
    this.status.set('ALL');
    this.page.set(1);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.load();
  }

  protected create(): void {
    void this.router.navigate(['/merchant-route', 'create']);
  }

  protected open(merchant: Merchant): void {
    void this.router.navigate(['/merchant-route', this.canEdit() ? 'edit' : 'view', merchant.id]);
  }

  protected onAction(event: PfTableActionEvent<Merchant>): void {
    if (event.action === 'switch') {
      this.switchTo(event.row);
    } else {
      this.open(event.row);
    }
  }

  /** Makes the merchant the admin's working context, then opens its dashboard. */
  protected switchTo(merchant: Merchant): void {
    this.userService.selectMerchant(merchant.id);
    this.userService.loadMerchants().subscribe();
    this.toaster.info(`You are now working in ${merchant.name}.`, { title: 'Merchant context' });
    void this.router.navigate(['/dashboard']);
  }

  /**
   * A MID ("mer_...") is looked up directly (one row or none); any other text, and the name
   * input, search name, slug and contact email.
   */
  private fetch(): Observable<{ rows: Merchant[]; pagination: Pagination | null }> {
    const mid = this.midFilter.value.trim();
    const name = this.nameFilter.value.trim();
    const status = this.status();
    if (mid.toLowerCase().startsWith('mer_')) {
      return this.service.get(mid, true).pipe(
        map((merchant) => {
          const matches =
            (status === 'ALL' || merchant.status === status) &&
            (!name || merchant.name.toLowerCase().includes(name.toLowerCase()));
          const rows = matches ? [merchant] : [];
          return {
            rows,
            pagination: {
              currentPage: 1,
              limit: MERCHANT_PAGE_SIZE,
              totalPages: 1,
              totalItems: rows.length,
            },
          };
        }),
        catchError(() => of({ rows: [], pagination: null })),
      );
    }
    const query: MerchantListQuery = {
      page: this.page(),
      limit: MERCHANT_PAGE_SIZE,
      sort: '-createdAt',
      ...(name || mid ? { q: name || mid } : {}),
      ...(status !== 'ALL' ? { status } : {}),
    };
    return this.service.list(query).pipe(
      map((response) => ({ rows: response.data, pagination: response.pagination ?? null })),
      catchError(() => of({ rows: [], pagination: null })),
    );
  }
}
