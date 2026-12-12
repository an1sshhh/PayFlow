import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { finalize } from 'rxjs';

import {
  BreadcrumbItem,
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfListViewComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfStatsWidgetComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../shared/components';
import { DEFAULT_PAGE_SIZE, PageChangeEvent, Pagination } from '../../shared/models/common.model';
import { GatewayTxnKind } from '../../shared/models/gateway.model';
import {
  Settlement,
  SettlementItem,
  SettlementItemListQuery,
} from '../../shared/models/settlement.model';
import { ApiService } from '../../shared/services/api.service';
import { gatewayLabel, humanize } from '../../shared/utils';
import { SettlementsService } from '../settlements.service';

/** One settlement: totals and every settled gateway transaction. */
@Component({
  selector: 'app-settlement-view',
  standalone: true,
  imports: [
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfListViewComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfStatsWidgetComponent,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlement-view.component.html',
  styleUrls: ['./settlement-view.component.scss'],
})
export class SettlementViewComponent implements OnInit {
  private readonly service = inject(SettlementsService);
  private readonly route = inject(ActivatedRoute);

  protected readonly settlementId = this.route.snapshot.paramMap.get('settlementId') ?? '';

  protected readonly loading = signal(true);
  protected readonly settlement = signal<Settlement | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly notFound = signal(false);

  protected readonly itemsLoading = signal(false);
  protected readonly items = signal<SettlementItem[]>([]);
  protected readonly itemsPagination = signal<Pagination | null>(null);
  protected readonly itemsQuery = signal<SettlementItemListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-occurredAt',
  });
  protected readonly kindOptions = this.service.kindOptions();

  protected readonly title = computed(() => this.settlement()?.reference ?? 'Settlement');
  protected readonly subtitle = computed(() => {
    const settlement = this.settlement();
    return settlement
      ? `${gatewayLabel(settlement.gatewayCode)} - ${this.service.periodLabel(settlement)}`
      : '';
  });
  protected readonly breadcrumbs = computed<BreadcrumbItem[]>(() => [
    { label: 'Settlements', link: '/settlements' },
    { label: this.settlement()?.reference ?? this.settlementId },
  ]);
  protected readonly summary = computed(() => {
    const settlement = this.settlement();
    return settlement ? this.service.summaryItems(settlement) : [];
  });

  protected readonly itemColumns: PfTableColumn<SettlementItem>[] = [
    { key: 'occurredAt', label: 'Occurred', type: 'date', sortable: true },
    { key: 'kind', label: 'Kind', format: (row) => humanize(row.kind) },
    {
      key: 'paymentId',
      label: 'Payment',
      type: 'code',
      subKey: 'refundId',
      link: (row) => ['/transactions', row.paymentId],
    },
    {
      key: 'gatewayRef',
      label: 'Gateway reference',
      type: 'code',
      subKey: 'gatewayRefundRef',
      hideOn: 'tablet',
    },
    { key: 'merchantId', label: 'Merchant', type: 'code', hideOn: 'tablet' },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'fee', label: 'Fee', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'net', label: 'Net', type: 'money', align: 'right' },
  ];

  ngOnInit(): void {
    this.load();
    this.loadItems();
  }

  protected load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .get(this.settlementId, { skipErrorToast: true })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (settlement) => this.settlement.set(settlement),
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          if (apiError.status === 404) {
            this.notFound.set(true);
            return;
          }
          this.loadError.set(
            apiError.requestId
              ? `${apiError.message} (request ${apiError.requestId})`
              : apiError.message,
          );
        },
      });
  }

  protected onKind(value: string | number | boolean | null): void {
    const kind = typeof value === 'string' && value ? (value as GatewayTxnKind) : undefined;
    this.itemsQuery.update((query) => ({ ...query, kind, page: 1 }));
    this.loadItems();
  }

  protected onItemsPage(event: PageChangeEvent): void {
    this.itemsQuery.update((query) => ({ ...query, ...event }));
    this.loadItems();
  }

  protected onItemsSort(sort: string): void {
    this.itemsQuery.update((query) => ({ ...query, sort, page: 1 }));
    this.loadItems();
  }

  protected reload(): void {
    this.load();
    this.loadItems();
  }

  protected loadItems(): void {
    this.itemsLoading.set(true);
    this.service
      .items(this.settlementId, this.itemsQuery())
      .pipe(finalize(() => this.itemsLoading.set(false)))
      .subscribe({
        next: (response) => {
          this.items.set(response.data);
          this.itemsPagination.set(response.pagination ?? null);
        },
        error: () => this.items.set([]),
      });
  }
}
