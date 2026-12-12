import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
} from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfDatePickerComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfMultiSelectValue,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
} from '../shared/components';
import { PageChangeEvent, Pagination, Refund } from '../shared/models';
import { DatePipe } from '../shared/pipes';
import { ApiService, UserService } from '../shared/services';
import { gatewayLabel, humanize, revealErrors } from '../shared/utils';
import {
  EMPTY_REFUND_FILTERS,
  REFUND_GATEWAY_OPTIONS,
  REFUND_STATUS_OPTIONS,
  RefundFilterValue,
  RefundPaging,
  RefundsService,
} from './refunds.service';

@Component({
  selector: 'app-refunds',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfButtonComponent,
    PfDatePickerComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableComponent,
    PfTableExpandDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './refunds.component.html',
  styleUrls: ['./refunds.component.scss'],
})
export class RefundsComponent implements OnInit {
  private readonly service = inject(RefundsService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  protected readonly userService = inject(UserService);

  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = signal<Refund[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly paging = signal<RefundPaging>({ page: 1, limit: 20, sort: '-createdAt' });
  protected readonly activeFilters = signal(0);

  protected readonly showMerchant = this.userService.isAllMerchants();
  protected readonly statusOptions = REFUND_STATUS_OPTIONS;
  protected readonly gatewayOptions = REFUND_GATEWAY_OPTIONS;

  protected readonly filters = this.fb.nonNullable.group({
    paymentId: ['', [(control: AbstractControl<string>) => this.paymentIdValidator(control)]],
    status: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    gatewayCode: this.fb.control<string | null>(null),
    from: [''],
    to: [''],
  });

  protected readonly columns: PfTableColumn<Refund>[] = [
    { key: 'id', label: 'Refund', type: 'code', copyable: true, subKey: 'gatewayRefundRef' },
    {
      key: 'paymentId',
      label: 'Payment',
      type: 'code',
      copyable: true,
      link: (row) => ['/transactions', row.paymentId],
    },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right', sortable: true },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'refund' },
    {
      key: 'gatewayCode',
      label: 'Gateway',
      format: (row) => gatewayLabel(row.gatewayCode),
      hideOn: 'mobile',
    },
    ...(this.showMerchant
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            type: 'code',
            hideOn: 'tablet',
          } as PfTableColumn<Refund>,
        ]
      : []),
    { key: 'reason', label: 'Reason', hideOn: 'tablet' },
    { key: 'createdAt', label: 'Created', type: 'date', sortable: true },
  ];

  protected readonly actions: PfTableAction<Refund>[] = [
    { id: 'payment', label: 'Open payment', icon: 'external-link' },
  ];

  ngOnInit(): void {
    const state = this.service.fromParams(this.route.snapshot.queryParamMap);
    this.filters.setValue(state.filters);
    this.paging.set(state.paging);
    this.load();
  }

  protected load(): void {
    const filters = this.filterValue();
    this.activeFilters.set(this.service.activeFilterCount(filters));
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: this.service.toParams(filters, this.paging()),
      replaceUrl: true,
    });
    this.loading.set(true);
    this.error.set(null);
    this.service
      .list(this.service.buildQuery(filters, this.paging()))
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
    this.filters.reset(EMPTY_REFUND_FILTERS);
    this.paging.update((paging) => ({ ...paging, page: 1, sort: '-createdAt' }));
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.paging.update((paging) => ({ ...paging, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.paging.update((paging) => ({ ...paging, sort, page: 1 }));
    this.load();
  }

  protected openPayment(refund: Refund): void {
    void this.router.navigate(['/transactions', refund.paymentId]);
  }

  protected onAction(event: PfTableActionEvent<Refund>): void {
    if (event.action === 'payment') {
      this.openPayment(event.row);
    }
  }

  protected failureLabel(code: string): string {
    return humanize(code);
  }

  private filterValue(): RefundFilterValue {
    const raw = this.filters.getRawValue();
    return { ...raw, status: raw.status.map(String) };
  }

  private paymentIdValidator(control: AbstractControl<string>): ValidationErrors | null {
    return this.service.isPaymentId(control.value ?? '')
      ? null
      : { pattern: 'A payment id starts with pay_' };
  }
}
