import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription, finalize, timer } from 'rxjs';

import { environment } from '../../../environments/environment';
import {
  PfButtonComponent,
  PfDatePickerComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../shared/components';
import { DEFAULT_PAGE_SIZE, PageChangeEvent, Pagination } from '../../shared/models/common.model';
import {
  WebhookDelivery,
  WebhookDeliveryListQuery,
  WebhookDeliveryStatus,
  WebhookEndpoint,
} from '../../shared/models/webhook.model';
import { DatePipe } from '../../shared/pipes';
import { ToasterService } from '../../shared/services/toaster.service';
import { UserService } from '../../shared/services/user.service';
import { toIsoEndOfDayExclusive, toIsoStartOfDay } from '../../shared/utils';
import { WebhooksService } from '../webhooks.service';

const ACTIVE_STATUSES: readonly WebhookDeliveryStatus[] = ['PENDING', 'DELIVERING', 'RETRYING'];

/** Deliveries log with filters; refreshes itself while deliveries are still in flight. */
@Component({
  selector: 'app-webhook-deliveries',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfButtonComponent,
    PfDatePickerComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhook-deliveries.component.html',
  styleUrls: ['./webhook-deliveries.component.scss'],
})
export class WebhookDeliveriesComponent implements OnInit {
  private readonly service = inject(WebhooksService);
  private readonly toaster = inject(ToasterService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);
  private readonly userService = inject(UserService);
  private readonly destroyRef = inject(DestroyRef);

  /** Endpoints offered in the endpoint filter. */
  readonly endpoints = input<readonly WebhookEndpoint[]>([]);
  /** Endpoint filter applied on first load (from `?endpointId=`). */
  readonly initialEndpointId = input<string | null>(null);
  readonly canWrite = input<boolean>(false);

  protected readonly loading = signal(false);
  protected readonly rows = signal<WebhookDelivery[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly replayingId = signal<string | null>(null);
  protected readonly query = signal<WebhookDeliveryListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly autoRefreshing = signal(false);

  protected readonly statusOptions = this.service.deliveryStatusOptions();
  protected readonly eventTypeOptions = this.service.deliveryEventTypeOptions();
  protected readonly endpointOptions = computed(() =>
    this.service.endpointOptions(this.endpoints()),
  );

  protected readonly filters = this.fb.nonNullable.group({
    q: [''],
    endpointId: this.fb.control<string | number | boolean | null>(null),
    eventType: this.fb.nonNullable.control<(string | number)[]>([]),
    status: this.fb.nonNullable.control<(string | number)[]>([]),
    from: [''],
    to: [''],
  });

  protected readonly columns = computed<PfTableColumn<WebhookDelivery>[]>(() => [
    {
      key: 'id',
      label: 'Delivery',
      type: 'code',
      subKey: 'eventId',
      link: (row) => ['/webhooks', 'deliveries', row.id],
    },
    { key: 'eventType', label: 'Event', mono: true },
    ...(this.userService.isAllMerchants()
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            type: 'code',
            hideOn: 'tablet',
          } satisfies PfTableColumn<WebhookDelivery>,
        ]
      : []),
    { key: 'url', label: 'Endpoint', mono: true, hideOn: 'tablet' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'webhook-delivery' },
    { key: 'attemptCount', label: 'Attempts', align: 'right', hideOn: 'mobile' },
    { key: 'lastStatusCode', label: 'Last HTTP', align: 'right', hideOn: 'mobile' },
    { key: 'createdAt', label: 'Created', type: 'date', sortable: true },
  ]);

  protected readonly actions: PfTableAction<WebhookDelivery>[] = [
    { id: 'open', label: 'Details', icon: 'eye' },
    {
      id: 'replay',
      label: 'Replay',
      icon: 'refresh',
      hidden: (row) => !this.canWrite() || !this.service.canReplay(row),
      disabled: (row) => this.replayingId() === row.id,
    },
  ];

  private poll: Subscription | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.poll?.unsubscribe());
  }

  ngOnInit(): void {
    const endpointId = this.initialEndpointId();
    if (endpointId) {
      this.filters.controls.endpointId.setValue(endpointId);
    }
    this.apply();
  }

  protected apply(): void {
    const value = this.filters.getRawValue();
    const search = value.q.trim();
    this.query.set({
      page: 1,
      limit: this.query().limit,
      sort: this.query().sort,
      endpointId:
        typeof value.endpointId === 'string' && value.endpointId ? value.endpointId : undefined,
      eventType: value.eventType.map(String),
      status: value.status.map(String) as WebhookDeliveryStatus[],
      from: toIsoStartOfDay(value.from),
      to: toIsoEndOfDayExclusive(value.to),
      ...this.searchFilter(search),
    });
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ q: '', endpointId: null, eventType: [], status: [], from: '', to: '' });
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

  protected open(delivery: WebhookDelivery): void {
    void this.router.navigate(['/webhooks', 'deliveries', delivery.id]);
  }

  protected onAction(event: PfTableActionEvent<WebhookDelivery>): void {
    if (event.action === 'open') {
      this.open(event.row);
    } else if (event.action === 'replay') {
      this.replay(event.row);
    }
  }

  /** `silent` = background refresh: no spinner over the rows. */
  protected load(silent = false): void {
    this.poll?.unsubscribe();
    this.poll = null;
    if (!silent) {
      this.loading.set(true);
    }
    this.loadError.set(null);
    this.service
      .listDeliveries(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
          this.schedulePoll(response.data);
        },
        error: (error: unknown) => {
          if (!silent) {
            this.rows.set([]);
          }
          this.autoRefreshing.set(false);
          this.loadError.set(
            error instanceof Error ? error.message : 'Could not load the deliveries',
          );
        },
      });
  }

  private replay(delivery: WebhookDelivery): void {
    this.replayingId.set(delivery.id);
    this.service
      .replayDelivery(delivery.id)
      .pipe(finalize(() => this.replayingId.set(null)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message, { detail: `New delivery ${response.data.id}` });
          this.load();
        },
      });
  }

  /** Refresh while any visible delivery is still pending, being delivered or retrying. */
  private schedulePoll(rows: readonly WebhookDelivery[]): void {
    const active = rows.some((row) => ACTIVE_STATUSES.includes(row.status));
    this.autoRefreshing.set(active);
    if (active) {
      this.poll = timer(environment.pollIntervalMs).subscribe(() => this.load(true));
    }
  }

  /** The search box accepts an event, payment or refund id. */
  private searchFilter(search: string): Partial<WebhookDeliveryListQuery> {
    if (!search) {
      return {};
    }
    if (search.startsWith('pay_')) {
      return { paymentId: search };
    }
    if (search.startsWith('ref_')) {
      return { refundId: search };
    }
    return { eventId: search };
  }
}
