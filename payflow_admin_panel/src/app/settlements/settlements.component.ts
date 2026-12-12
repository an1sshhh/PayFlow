import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize } from 'rxjs';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfCardComponent,
  PfDatePickerComponent,
  PfEmptyStateComponent,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import {
  CURRENCY_OPTIONS,
  Currency,
  DEFAULT_CURRENCY,
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
} from '../shared/models/common.model';
import {
  PendingSettlement,
  Settlement,
  SettlementListQuery,
  SettlementStatus,
} from '../shared/models/settlement.model';
import { DatePipe } from '../shared/pipes';
import { UserService } from '../shared/services/user.service';
import { gatewayLabel, toIsoEndOfDayExclusive, toIsoStartOfDay } from '../shared/utils';
import { SettlementGenerateComponent } from './settlement-generate/settlement-generate.component';
import { SettlementsService } from './settlements.service';

/** Gateway settlements: what each gateway holds now, history, and generation (admin). */
@Component({
  selector: 'app-settlements',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfButtonComponent,
    PfCardComponent,
    PfDatePickerComponent,
    PfEmptyStateComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
    SettlementGenerateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlements.component.html',
  styleUrls: ['./settlements.component.scss'],
})
export class SettlementsComponent implements OnInit {
  protected readonly service = inject(SettlementsService);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.settlements);
  protected readonly gatewayLabel = gatewayLabel;

  // Pending (ready to settle)
  protected readonly pendingCurrency = signal<Currency>(DEFAULT_CURRENCY);
  protected readonly pendingLoading = signal(false);
  protected readonly pending = signal<PendingSettlement[]>([]);
  protected readonly pendingError = signal<string | null>(null);

  // History
  protected readonly loading = signal(false);
  protected readonly rows = signal<Settlement[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly query = signal<SettlementListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });

  // Generate drawer
  protected readonly generateOpen = signal(false);
  protected readonly generateGateway = signal<string | null>(null);

  protected readonly gatewayOptions = this.service.gatewayOptions();
  protected readonly statusOptions = this.service.statusOptions();
  protected readonly currencyOptions = CURRENCY_OPTIONS;

  protected readonly filters = this.fb.nonNullable.group({
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
    status: this.fb.control<string | number | boolean | null>(null),
    currency: this.fb.control<string | number | boolean | null>(null),
    from: [''],
    to: [''],
  });

  protected readonly columns: PfTableColumn<Settlement>[] = [
    {
      key: 'reference',
      label: 'Settlement',
      mono: true,
      subKey: 'id',
      link: (row) => ['/settlements', row.id],
    },
    { key: 'gatewayCode', label: 'Gateway', format: (row) => gatewayLabel(row.gatewayCode) },
    { key: 'period', label: 'Period', hideOn: 'tablet' },
    { key: 'grossAmount', label: 'Gross', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'feeAmount', label: 'Fees', type: 'money', align: 'right', hideOn: 'tablet' },
    { key: 'refundAmount', label: 'Refunds', type: 'money', align: 'right', hideOn: 'tablet' },
    { key: 'netAmount', label: 'Net', type: 'money', align: 'right', sortable: true },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'settlement', hideOn: 'mobile' },
    { key: 'createdAt', label: 'Generated', type: 'date', sortable: true, hideOn: 'mobile' },
  ];

  ngOnInit(): void {
    this.loadPending();
    this.apply();
  }

  // ── Pending ──────────────────────────────────────────────────────────────

  protected onPendingCurrency(value: string | number | boolean | null): void {
    if (typeof value === 'string' && value !== this.pendingCurrency()) {
      this.pendingCurrency.set(value as Currency);
      this.loadPending();
    }
  }

  protected loadPending(): void {
    this.pendingLoading.set(true);
    this.pendingError.set(null);
    this.service
      .pending(this.pendingCurrency(), { skipErrorToast: true })
      .pipe(finalize(() => this.pendingLoading.set(false)))
      .subscribe({
        next: (rows) => this.pending.set(this.service.sortPending(rows)),
        error: (error: unknown) => {
          this.pending.set([]);
          this.pendingError.set(
            error instanceof Error ? error.message : 'Could not load pending amounts',
          );
        },
      });
  }

  protected openGenerate(gatewayCode: string | null = null): void {
    this.generateGateway.set(gatewayCode);
    this.generateOpen.set(true);
  }

  protected onGenerated(settlement: Settlement): void {
    void this.router.navigate(['/settlements', settlement.id]);
  }

  // ── History ──────────────────────────────────────────────────────────────

  protected apply(): void {
    const value = this.filters.getRawValue();
    this.query.set({
      page: 1,
      limit: this.query().limit,
      sort: this.query().sort,
      gatewayCode:
        typeof value.gatewayCode === 'string' && value.gatewayCode ? value.gatewayCode : undefined,
      status:
        typeof value.status === 'string' && value.status
          ? (value.status as SettlementStatus)
          : undefined,
      currency:
        typeof value.currency === 'string' && value.currency
          ? (value.currency as Currency)
          : undefined,
      from: toIsoStartOfDay(value.from),
      to: toIsoEndOfDayExclusive(value.to),
    });
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ gatewayCode: null, status: null, currency: null, from: '', to: '' });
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

  protected open(settlement: Settlement): void {
    void this.router.navigate(['/settlements', settlement.id]);
  }

  protected reload(): void {
    this.loadPending();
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
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.loadError.set(
            error instanceof Error ? error.message : 'Could not load the settlements',
          );
        },
      });
  }
}
