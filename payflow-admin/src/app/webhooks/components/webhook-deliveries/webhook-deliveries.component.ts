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

import { environment } from '../../../../environments/environment';
import { PAGE_PERMISSIONS } from '../../../app.permissions';
import {
  PfButtonComponent,
  PfChipComponent,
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
} from '../../../shared/components';
import {
  PageChangeEvent,
  Pagination,
  WebhookDelivery,
  WebhookDeliveryListQuery,
  WebhookDeliveryStatus,
  WebhookEndpoint,
} from '../../../shared/models';
import { DatePipe } from '../../../shared/pipes';
import { ApiService, ToasterService, UserService } from '../../../shared/services';
import {
  DATE_PRESETS,
  DatePresetKey,
  istTodayValue,
  presetRangeValues,
} from '../../../shared/utils';
import { WEBHOOK_PAGE_SIZE, WebhooksService } from '../../webhooks.service';

const ACTIVE_STATUSES: readonly WebhookDeliveryStatus[] = ['PENDING', 'DELIVERING', 'RETRYING'];

/** Quick-range chip: 'All time' (no dates) plus the shared presets. */
type DeliveryDatePreset = DatePresetKey | 'all';

const DELIVERY_PRESETS: readonly { key: DeliveryDatePreset; label: string }[] = [
  { key: 'all', label: 'All time' },
  ...DATE_PRESETS,
];

/** The chip of a From / To pair: 'all' when both are empty, a preset whose days match, else 'custom'. */
function presetFor(from: string, to: string): DeliveryDatePreset {
  if (!from && !to) {
    return 'all';
  }
  const match = DATE_PRESETS.find((item) => {
    if (item.key === 'custom') {
      return false;
    }
    const range = presetRangeValues(item.key);
    return range.from === from && range.to === to;
  });
  return match?.key ?? 'custom';
}

/** 'Deliveries' tab: filters, the delivery log and replay. Refreshes while deliveries are in flight. */
@Component({
  selector: 'app-webhook-deliveries',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfButtonComponent,
    PfChipComponent,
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

  /** Endpoint filter applied on first load (from `?endpointId=`). */
  readonly initialEndpointId = input<string | null>(null);

  protected readonly canReplay = computed(() =>
    this.userService.canWritePage(PAGE_PERMISSIONS.webhookDeliveries),
  );
  protected readonly presets = DELIVERY_PRESETS;
  /** Selected chip; starts at the range the first load uses (no dates: 'All time'). */
  protected readonly preset = signal<DeliveryDatePreset>('all');
  protected readonly today = istTodayValue();

  protected readonly loading = signal(false);
  protected readonly rows = signal<WebhookDelivery[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly replayingId = signal<string | null>(null);
  protected readonly query = signal<WebhookDeliveryListQuery>({
    page: 1,
    limit: WEBHOOK_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly autoRefreshing = signal(false);

  protected readonly endpoints = signal<WebhookEndpoint[]>([]);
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

  protected readonly columns = computed<PfTableColumn<WebhookDelivery>[]>(() => {
    const merchants = this.userService.merchants();
    return [
      {
        key: 'id',
        label: 'Delivery',
        type: 'code',
        subKey: 'eventId',
        subMono: true,
        link: (row) => ['/webhooks', 'deliveries', row.id],
      },
      // Event type with the endpoint URL under it (template), so Created stays on screen at 1440.
      { key: 'eventType', label: 'Event and endpoint', mono: true },
      ...(this.userService.isAllMerchants()
        ? [
            {
              key: 'merchantId',
              label: 'Merchant',
              format: (row) => this.service.merchantLabel(row.merchantId, merchants),
              hideOn: 'tablet',
            } satisfies PfTableColumn<WebhookDelivery>,
          ]
        : []),
      { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'webhook-delivery' },
      { key: 'attemptCount', label: 'Attempts', align: 'right', hideOn: 'mobile' },
      { key: 'lastStatusCode', label: 'Last HTTP', align: 'right', hideOn: 'mobile' },
      { key: 'createdAt', label: 'Created', type: 'date', sortable: true },
    ];
  });

  protected readonly actions: PfTableAction<WebhookDelivery>[] = [
    { id: 'open', label: 'Details', icon: 'eye' },
    {
      id: 'replay',
      label: 'Replay',
      icon: 'send',
      loading: (row) => this.replayingId() === row.id,
      hidden: (row) => !this.canReplay() || !this.service.canReplay(row),
      disabled: (row) => this.replayingId() === row.id,
    },
  ];

  private poll: Subscription | null = null;
  private request: Subscription | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.poll?.unsubscribe();
      this.request?.unsubscribe();
    });
  }

  ngOnInit(): void {
    const endpointId = this.initialEndpointId();
    if (endpointId) {
      this.filters.controls.endpointId.setValue(endpointId);
    }
    this.service.listEndpointOptions().subscribe({
      next: (endpoints) => this.endpoints.set(endpoints),
      error: () => this.endpoints.set([]),
    });
    this.search();
  }

  /** Preset chips fill From / To ('All time' clears them); 'Search' runs the search. */
  protected setPreset(key: DeliveryDatePreset): void {
    this.preset.set(key);
    if (key === 'all') {
      this.filters.patchValue({ from: '', to: '' });
    } else if (key !== 'custom') {
      this.filters.patchValue(presetRangeValues(key));
    }
  }

  /** Editing a date by hand selects the chip of the new range ('Custom' when none matches). */
  protected onDateEdited(): void {
    this.syncPreset();
  }

  private syncPreset(): void {
    const { from, to } = this.filters.getRawValue();
    this.preset.set(presetFor(from, to));
  }

  protected search(): void {
    // The chip follows the dates actually searched: 'Custom' with no dates is 'All time'.
    this.syncPreset();
    const result = this.service.buildDeliveryQuery(this.filters.getRawValue(), this.query());
    if (!result.ok) {
      this.toaster.warning(result.message);
      return;
    }
    this.query.set(result.query);
    this.load();
  }

  protected reset(): void {
    this.preset.set('all');
    this.filters.reset({ q: '', endpointId: null, eventType: [], status: [], from: '', to: '' });
    this.search();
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
    // The newest load wins: a manual search cancels a background refresh in flight and the
    // other way round, so an older response never overwrites newer rows.
    this.request?.unsubscribe();
    if (!silent) {
      this.loading.set(true);
    }
    this.loadError.set(null);
    // The banner above the table shows the error (no toast as well; polling stays quiet).
    this.request = this.service
      .listDeliveries(this.query(), { skipErrorToast: true })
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
          this.loadError.set(ApiService.toApiError(error).message);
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
}
