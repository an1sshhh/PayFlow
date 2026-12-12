import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
} from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { finalize } from 'rxjs';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfDatePickerComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfMultiSelectValue,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination, Payment } from '../shared/models';
import { MoneyPipe } from '../shared/pipes';
import { ApiService, UserService } from '../shared/services';
import { gatewayLabel, revealErrors, toMinorUnits } from '../shared/utils';
import {
  EMPTY_PAYMENT_FILTERS,
  GATEWAY_OPTIONS,
  METHOD_OPTIONS,
  PAYMENT_STATUS_OPTIONS,
  PaymentFilterValue,
  TransactionsService,
} from './transactions.service';

/** Optional amount in major units with at most 2 decimals. */
function optionalAmount(control: AbstractControl<string>): ValidationErrors | null {
  const value = (control.value ?? '').trim();
  return value === '' || toMinorUnits(value) !== null ? null : { amount: true };
}

@Component({
  selector: 'app-transactions',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MoneyPipe,
    PfButtonComponent,
    PfDatePickerComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transactions.component.html',
  styleUrls: ['./transactions.component.scss'],
})
export class TransactionsComponent implements OnInit {
  private readonly service = inject(TransactionsService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  protected readonly userService = inject(UserService);

  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = signal<Payment[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly paging = signal({ page: 1, limit: 20, sort: '-createdAt' });
  protected readonly activeFilters = signal(0);

  protected readonly canTestPayment = this.userService.canWritePage(PAGE_PERMISSIONS.testPayment);
  protected readonly showMerchant = this.userService.isAllMerchants();

  protected readonly statusOptions = PAYMENT_STATUS_OPTIONS;
  protected readonly gatewayOptions = GATEWAY_OPTIONS;
  protected readonly methodOptions = METHOD_OPTIONS;

  protected readonly filters = this.fb.nonNullable.group({
    q: [''],
    status: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    gatewayCode: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    method: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    from: [''],
    to: [''],
    amountMin: ['', [optionalAmount]],
    amountMax: ['', [optionalAmount]],
  });

  protected readonly columns: PfTableColumn<Payment>[] = [
    {
      key: 'id',
      label: 'Payment',
      type: 'code',
      copyable: true,
      subKey: 'orderId',
      link: (row) => ['/transactions', row.id],
    },
    { key: 'amount', label: 'Amount', type: 'money', sortable: true, align: 'right' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'payment', sortable: true },
    {
      key: 'method',
      label: 'Method',
      format: (row) => this.service.methodLabel(row),
      hideOn: 'mobile',
    },
    {
      key: 'gatewayCode',
      label: 'Gateway',
      format: (row) =>
        row.gatewayCode
          ? `${gatewayLabel(row.gatewayCode)}${row.attemptCount > 1 ? ` (${row.attemptCount} attempts)` : ''}`
          : '-',
      hideOn: 'mobile',
    },
    ...(this.showMerchant
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            type: 'code',
            hideOn: 'tablet',
          } as PfTableColumn<Payment>,
        ]
      : []),
    { key: 'customer.email', label: 'Customer', hideOn: 'tablet' },
    { key: 'createdAt', label: 'Created', type: 'date', sortable: true },
  ];

  protected readonly actions: PfTableAction<Payment>[] = [
    { id: 'view', label: 'View payment', icon: 'eye' },
  ];

  ngOnInit(): void {
    const state = this.service.filtersFromParams(this.route.snapshot.queryParamMap);
    this.filters.setValue(state.filters);
    this.paging.set({ page: state.page, limit: state.limit, sort: state.sort });
    this.load();
  }

  protected load(): void {
    const filters = this.filterValue();
    this.activeFilters.set(this.service.activeFilterCount(filters));
    this.syncUrl(filters);
    this.loading.set(true);
    this.error.set(null);
    this.service
      .list(this.service.buildListQuery(filters, this.paging()))
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.pagination.set(null);
          this.error.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected apply(): void {
    if (this.filters.invalid) {
      revealErrors(this.filters);
      return;
    }
    this.paging.update((paging) => ({ ...paging, page: 1 }));
    this.load();
  }

  protected reset(): void {
    this.filters.reset(EMPTY_PAYMENT_FILTERS);
    this.paging.set({ page: 1, limit: this.paging().limit, sort: '-createdAt' });
    this.load();
  }

  protected onSearch(): void {
    this.apply();
  }

  protected onPage(event: PageChangeEvent): void {
    this.paging.update((paging) => ({ ...paging, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.paging.update((paging) => ({ ...paging, sort, page: 1 }));
    this.load();
  }

  protected open(payment: Payment): void {
    void this.router.navigate(['/transactions', payment.id]);
  }

  protected onAction(event: PfTableActionEvent<Payment>): void {
    if (event.action === 'view') {
      this.open(event.row);
    }
  }

  protected newTestPayment(): void {
    void this.router.navigate(['/transactions', 'new']);
  }

  private filterValue(): PaymentFilterValue {
    const raw = this.filters.getRawValue();
    return {
      ...raw,
      status: raw.status.map(String),
      gatewayCode: raw.gatewayCode.map(String),
      method: raw.method.map(String),
    };
  }

  private syncUrl(filters: PaymentFilterValue): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: this.service.filtersToParams(filters, this.paging()),
      replaceUrl: true,
    });
  }
}
