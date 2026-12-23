import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  ViewEncapsulation,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { finalize } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfSpinnerComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { PageChangeEvent, Pagination, SelectOption } from '../../../shared/models/common.model';
import {
  Settlement,
  SettlementItem,
  SettlementItemListQuery,
} from '../../../shared/models/settlement.model';
import { DatePipe, MoneyPipe } from '../../../shared/pipes';
import { humanize } from '../../../shared/utils';
import { SETTLEMENT_PAGE_SIZE, SettlementsService } from '../../settlements.service';

/**
 * Content of 'View Settlement Details': status, acquirer, period, the order summary (settled
 * transactions) and the three totals. Rendered in the list's modal and on /settlements/:id.
 */
@Component({
  selector: 'app-view-settlement',
  standalone: true,
  imports: [
    DatePipe,
    MoneyPipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfSpinnerComponent,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Not emulated: the print rules must hide the rest of the page. Every selector starts with
  // .view-settlement, so nothing leaks.
  encapsulation: ViewEncapsulation.None,
  templateUrl: './view-settlement.component.html',
  styleUrls: ['./view-settlement.component.scss'],
})
export class ViewSettlementComponent implements OnInit {
  private readonly service = inject(SettlementsService);

  readonly settlementId = input.required<string>();
  /** Acquirer names; loaded here when the host passes none. */
  readonly acquirers = input<SelectOption[] | null>(null);
  /** Shows the 'Close' button (modal use). */
  readonly showClose = input<boolean>(true);
  readonly closed = output<void>();

  protected readonly loading = signal(true);
  protected readonly settlement = signal<Settlement | null>(null);
  protected readonly failed = signal(false);
  private readonly loadedAcquirers = signal<SelectOption[]>([]);

  protected readonly itemsLoading = signal(false);
  protected readonly items = signal<SettlementItem[]>([]);
  protected readonly itemsPagination = signal<Pagination | null>(null);
  private readonly itemsQuery = signal<SettlementItemListQuery>({
    page: 1,
    limit: SETTLEMENT_PAGE_SIZE,
    sort: 'occurredAt',
  });

  protected readonly acquirerName = computed(() =>
    this.service.acquirerName(
      this.settlement()?.gatewayCode,
      this.acquirers() ?? this.loadedAcquirers(),
    ),
  );
  protected readonly totals = computed(() => {
    const settlement = this.settlement();
    return settlement ? this.service.totals(settlement) : null;
  });

  protected readonly columns: PfTableColumn<SettlementItem>[] = [
    {
      key: 'paymentId',
      label: 'Transaction ID',
      type: 'code',
      subKey: 'refundId',
      subMono: true,
      link: (row) => ['/transactions', 'pageview', row.paymentId],
    },
    { key: 'kind', label: 'Kind', format: (row) => humanize(row.kind), hideOn: 'mobile' },
    { key: 'fee', label: 'TDR', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'net', label: 'Settlement amount', type: 'money', align: 'right' },
  ];

  ngOnInit(): void {
    if (!this.acquirers()) {
      this.service.acquirerOptions().subscribe((options) => this.loadedAcquirers.set(options));
    }
    this.load();
    this.loadItems();
  }

  protected load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.service
      .get(this.settlementId(), { skipErrorToast: true })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (settlement) => this.settlement.set(settlement),
        error: () => {
          this.settlement.set(null);
          this.failed.set(true);
        },
      });
  }

  /** 'Try again': the settlement and its transactions. */
  protected retry(): void {
    this.load();
    this.loadItems();
  }

  protected onItemsPage(event: PageChangeEvent): void {
    this.itemsQuery.update((query) => ({ ...query, ...event }));
    this.loadItems();
  }

  /** Browser print of this view only (the print styles hide the rest of the page). */
  protected print(): void {
    window.print();
  }

  private loadItems(): void {
    this.itemsLoading.set(true);
    this.service
      .items(this.settlementId(), this.itemsQuery())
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
