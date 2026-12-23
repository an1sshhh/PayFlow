import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subscription, finalize, timer } from 'rxjs';

import { environment } from '../../../../environments/environment';
import { PAGE_PERMISSIONS } from '../../../app.permissions';
import {
  BreadcrumbItem,
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfJsonViewerComponent,
  PfListItem,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
  PfTimelineComponent,
} from '../../../shared/components';
import { WebhookDelivery, WebhookDeliveryAttempt } from '../../../shared/models/webhook.model';
import { ApiService } from '../../../shared/services/api.service';
import { ToasterService } from '../../../shared/services/toaster.service';
import { UserService } from '../../../shared/services/user.service';
import { formatDuration } from '../../../shared/utils';
import { WebhooksService } from '../../webhooks.service';
import { WebhookSignatureHelpComponent } from '../webhook-signature-help/webhook-signature-help.component';

/** One delivery: every attempt, the payload and headers, replay. Polls while in flight. */
@Component({
  selector: 'app-webhook-delivery-view',
  standalone: true,
  imports: [
    RouterLink,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfJsonViewerComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTableExpandDirective,
    PfTimelineComponent,
    WebhookSignatureHelpComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhook-delivery-view.component.html',
  styleUrls: ['./webhook-delivery-view.component.scss'],
})
export class WebhookDeliveryViewComponent implements OnInit {
  private readonly service = inject(WebhooksService);
  private readonly toaster = inject(ToasterService);
  private readonly userService = inject(UserService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  /** Signal: the replay banner links to a sibling delivery, which reuses this component. */
  protected readonly deliveryId = signal(this.route.snapshot.paramMap.get('deliveryId') ?? '');
  protected readonly canWrite = computed(() =>
    this.userService.canWritePage(PAGE_PERMISSIONS.webhookDeliveries),
  );

  protected readonly loading = signal(true);
  protected readonly delivery = signal<WebhookDelivery | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly notFound = signal(false);
  protected readonly replaying = signal(false);
  protected readonly replayedId = signal<string | null>(null);

  protected readonly breadcrumbs = computed<BreadcrumbItem[]>(() => [
    { label: 'Webhook configuration', link: '/webhooks' },
    { label: 'Deliveries', link: '/webhooks/deliveries' },
    { label: this.deliveryId() },
  ]);

  protected readonly isActive = computed(() => {
    const status = this.delivery()?.status;
    return status === 'PENDING' || status === 'DELIVERING' || status === 'RETRYING';
  });
  protected readonly canReplay = computed(() => {
    const delivery = this.delivery();
    return this.canWrite() && delivery !== null && this.service.canReplay(delivery);
  });
  protected readonly attempts = computed<WebhookDeliveryAttempt[]>(() =>
    [...(this.delivery()?.attempts ?? [])].sort((a, b) => b.attempt - a.attempt),
  );
  protected readonly timeline = computed(() => {
    const delivery = this.delivery();
    return delivery ? this.service.attemptTimeline(delivery) : [];
  });
  protected readonly headers = computed(() => {
    const delivery = this.delivery();
    return delivery ? this.service.requestHeaders(delivery) : null;
  });

  protected readonly summary = computed<PfListItem[]>(() => {
    const delivery = this.delivery();
    if (!delivery) {
      return [];
    }
    return [
      { label: 'Delivery ID', value: delivery.id, type: 'code', copyable: true },
      {
        label: 'Event ID',
        value: delivery.eventId,
        type: 'code',
        copyable: true,
        hint: 'Same on every retry and replay',
      },
      { label: 'Event type', value: delivery.eventType, type: 'code' },
      { label: 'Status', value: delivery.status, type: 'badge', badgeDomain: 'webhook-delivery' },
      { label: 'Endpoint URL', value: delivery.url, type: 'code', copyable: true, fullWidth: true },
      { label: 'Attempts', value: `${delivery.attemptCount} of ${delivery.maxAttempts}` },
      {
        label: 'Last HTTP status',
        value: delivery.lastStatusCode ?? (delivery.attemptCount ? 'No response' : '-'),
      },
      {
        label:
          delivery.status === 'RETRYING' || delivery.status === 'PENDING'
            ? 'Next attempt'
            : 'Last attempt',
        value:
          delivery.status === 'RETRYING' || delivery.status === 'PENDING'
            ? delivery.nextAttemptAt
            : delivery.lastAttemptAt,
        type: 'date',
      },
      { label: 'Delivered', value: delivery.deliveredAt, type: 'date' },
      {
        label: 'Payment',
        value: delivery.paymentId,
        type: 'code',
        link: delivery.paymentId ? ['/transactions', 'pageview', delivery.paymentId] : null,
      },
      { label: 'Refund', value: delivery.refundId, type: 'code', copyable: !!delivery.refundId },
      {
        label: 'Replay of',
        value: delivery.replayOf,
        type: 'code',
        link: delivery.replayOf ? ['/webhooks', 'deliveries', delivery.replayOf] : null,
      },
      { label: 'Created', value: delivery.createdAt, type: 'date' },
      ...(delivery.lastError
        ? [{ label: 'Last error', value: delivery.lastError, fullWidth: true } satisfies PfListItem]
        : []),
    ];
  });

  protected readonly attemptColumns: PfTableColumn<WebhookDeliveryAttempt>[] = [
    { key: 'attempt', label: '#', align: 'right', width: '56px' },
    { key: 'startedAt', label: 'Time', type: 'date', dateFormat: 'precise' },
    { key: 'statusCode', label: 'HTTP status', align: 'right', emptyText: 'No response' },
    {
      key: 'durationMs',
      label: 'Latency',
      align: 'right',
      format: (row) => formatDuration(row.durationMs),
    },
    { key: 'success', label: 'Result' },
    { key: 'error', label: 'Error', hideOn: 'mobile' },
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
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = params.get('deliveryId') ?? '';
      if (id !== this.deliveryId() || this.delivery() === null) {
        this.deliveryId.set(id);
        this.delivery.set(null);
        this.replayedId.set(null);
        this.load();
      }
    });
  }

  protected load(silent = false): void {
    this.poll?.unsubscribe();
    this.poll = null;
    // The newest load wins (another delivery opened, or a refresh during a background load).
    this.request?.unsubscribe();
    if (!silent) {
      this.loading.set(true);
    }
    this.loadError.set(null);
    this.request = this.service
      .getDelivery(this.deliveryId(), { skipErrorToast: true })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (delivery) => {
          this.delivery.set(delivery);
          this.notFound.set(false);
          if (this.isActive()) {
            this.poll = timer(environment.pollIntervalMs).subscribe(() => this.load(true));
          }
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          if (apiError.status === 404) {
            this.notFound.set(true);
            this.delivery.set(null);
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

  protected replay(): void {
    const delivery = this.delivery();
    if (!delivery) {
      return;
    }
    this.replaying.set(true);
    this.service
      .replayDelivery(delivery.id)
      .pipe(finalize(() => this.replaying.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message);
          this.replayedId.set(response.data.id);
        },
      });
  }
}
