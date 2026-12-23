import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS, PAGE_PERMISSIONS } from '../../../app.permissions';
import {
  PfButtonComponent,
  PfCopyButtonComponent,
  PfNotificationBannerComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import {
  PageChangeEvent,
  Pagination,
  SelectOption,
  WebhookEndpoint,
  WebhookEndpointListQuery,
  WebhookEndpointWithSecret,
} from '../../../shared/models';
import {
  ApiService,
  DialogService,
  SimpleAccessService,
  ToasterService,
  UserService,
} from '../../../shared/services';
import { WEBHOOK_MESSAGES, WEBHOOK_PAGE_SIZE, WebhooksService } from '../../webhooks.service';
import { WebhookFormComponent, WebhookSaved } from '../webhook-form/webhook-form.component';

interface RevealedSecret {
  endpointUrl: string;
  secret: string;
  rotated: boolean;
}

/** Row actions that call the API and show a spinner while they run. */
type WebhookRowAction = 'test' | 'toggle' | 'rotate' | 'delete';

/**
 * The 'Webhooks' tab: card 'Webhook List' with 'Add New', the endpoint table and its row
 * actions, the Add / Edit / View modal and the one-time signing secret banner.
 */
@Component({
  selector: 'app-webhook-list',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfCopyButtonComponent,
    PfNotificationBannerComponent,
    PfTableComponent,
    WebhookFormComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhook-list.component.html',
  styleUrls: ['./webhook-list.component.scss'],
})
export class WebhookListComponent implements OnInit {
  private readonly service = inject(WebhooksService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly router = inject(Router);
  private request: Subscription | null = null;

  /** Total number of endpoints (the page shows it on the tab). */
  readonly totalChange = output<number | null>();

  protected readonly messages = WEBHOOK_MESSAGES;
  protected readonly canWrite = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.webhooks, 'Edit'),
  );
  protected readonly canViewDeliveries = computed(() =>
    this.userService.canViewPage(PAGE_PERMISSIONS.webhookDeliveries),
  );
  protected readonly isAllMerchants = this.userService.isAllMerchants;

  protected readonly loading = signal(false);
  protected readonly endpoints = signal<WebhookEndpoint[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly query = signal<WebhookEndpointListQuery>({
    page: 1,
    limit: WEBHOOK_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly eventTypeOptions = signal<SelectOption[]>(this.service.eventTypeOptions([]));
  /** The row action in flight: only that action spins, the row's other actions are disabled. */
  protected readonly busy = signal<{ id: string; action: WebhookRowAction } | null>(null);

  protected readonly formOpen = signal(false);
  protected readonly editing = signal<WebhookEndpoint | null>(null);
  protected readonly revealedSecret = signal<RevealedSecret | null>(null);

  protected readonly columns = computed<PfTableColumn<WebhookEndpoint>[]>(() => {
    const merchants = this.userService.merchants();
    return [
      { key: 'url', label: 'URL', mono: true, subKey: 'description', copyable: true },
      ...(this.isAllMerchants()
        ? [
            {
              key: 'merchantId',
              label: 'Merchant',
              format: (row) => this.service.merchantLabel(row.merchantId, merchants),
              hideOn: 'tablet',
            } satisfies PfTableColumn<WebhookEndpoint>,
          ]
        : []),
      {
        key: 'events',
        label: 'Events',
        format: (row) => this.service.eventsLabel(row.events),
        hideOn: 'mobile',
      },
      { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'webhook-endpoint' },
      {
        key: 'lastDeliveryAt',
        label: 'Last delivery',
        format: (row) => this.service.deliveryHealth(row),
        hideOn: 'tablet',
      },
      {
        key: 'secretLast4',
        label: 'Secret',
        format: (row) => this.service.secretLabel(row),
        mono: true,
        hideOn: 'tablet',
      },
      {
        key: 'createdAt',
        label: 'Created',
        type: 'date',
        dateFormat: 'date',
        sortable: true,
        hideOn: 'mobile',
      },
    ];
  });

  protected readonly actions: PfTableAction<WebhookEndpoint>[] = [
    { id: 'edit', label: 'Edit', icon: 'edit', hidden: () => !this.canWrite() },
    { id: 'edit', label: 'View', icon: 'eye', hidden: () => this.canWrite() },
    {
      id: 'deliveries',
      label: 'View deliveries',
      icon: 'send',
      hidden: () => !this.canViewDeliveries(),
    },
    {
      id: 'test',
      label: 'Send test event',
      icon: 'play',
      hidden: () => !this.canWrite(),
      disabled: (row) => row.status !== 'ENABLED' || this.busy()?.id === row.id,
      loading: (row) => this.isBusy(row, 'test'),
    },
    {
      id: 'toggle',
      label: 'Disable',
      icon: 'pause',
      hidden: (row) => !this.canWrite() || row.status !== 'ENABLED',
      disabled: (row) => this.busy()?.id === row.id,
      loading: (row) => this.isBusy(row, 'toggle'),
    },
    {
      id: 'toggle',
      label: 'Enable',
      icon: 'play',
      hidden: (row) => !this.canWrite() || row.status === 'ENABLED',
      disabled: (row) => this.busy()?.id === row.id,
      loading: (row) => this.isBusy(row, 'toggle'),
    },
    {
      id: 'rotate',
      label: 'Rotate secret',
      icon: 'key',
      hidden: () => !this.canWrite(),
      disabled: (row) => this.busy()?.id === row.id,
      loading: (row) => this.isBusy(row, 'rotate'),
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: 'trash',
      tone: 'warning',
      hidden: () => !this.canWrite(),
      disabled: (row) => this.busy()?.id === row.id,
      loading: (row) => this.isBusy(row, 'delete'),
    },
  ];

  private isBusy(row: WebhookEndpoint, action: WebhookRowAction): boolean {
    const busy = this.busy();
    return busy?.id === row.id && busy.action === action;
  }

  constructor() {
    inject(DestroyRef).onDestroy(() => this.request?.unsubscribe());
  }

  ngOnInit(): void {
    this.load();
    this.service.listEventTypes().subscribe({
      next: (types) => this.eventTypeOptions.set(this.service.eventTypeOptions(types)),
      error: () => undefined, // the static list stays in place
    });
  }

  protected load(): void {
    // A newer page or sort wins over a response still in flight.
    this.request?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    // The banner above the table shows the error (no toast as well).
    this.request = this.service
      .listEndpoints(this.query(), { skipErrorToast: true })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.endpoints.set(response.data);
          this.pagination.set(response.pagination ?? null);
          this.totalChange.emit(response.pagination?.totalItems ?? response.data.length);
        },
        error: (error: unknown) => {
          this.endpoints.set([]);
          this.totalChange.emit(null);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.query.update((query) => ({ ...query, sort, page: 1 }));
    this.load();
  }

  protected openAdd(): void {
    if (!this.canWrite() || this.isAllMerchants()) {
      return;
    }
    this.editing.set(null);
    this.formOpen.set(true);
  }

  protected onSaved(endpoint: WebhookSaved): void {
    if ('secret' in endpoint && endpoint.secret) {
      this.showSecret(endpoint, false);
    }
    this.load();
  }

  protected onAction(event: PfTableActionEvent<WebhookEndpoint>): void {
    const endpoint = event.row;
    switch (event.action) {
      case 'edit':
        this.editing.set(endpoint);
        this.formOpen.set(true);
        break;
      case 'deliveries':
        void this.router.navigate(['/webhooks', 'deliveries'], {
          queryParams: { endpointId: endpoint.id },
        });
        break;
      case 'test':
        this.sendTest(endpoint);
        break;
      case 'toggle':
        this.toggle(endpoint);
        break;
      case 'rotate':
        void this.rotate(endpoint);
        break;
      case 'delete':
        void this.remove(endpoint);
        break;
    }
  }

  private sendTest(endpoint: WebhookEndpoint): void {
    this.busy.set({ id: endpoint.id, action: 'test' });
    this.service
      .sendTestEvent(endpoint.id)
      .pipe(finalize(() => this.busy.set(null)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message, {
            detail: `Delivery ${response.data.id} queued for ${endpoint.url}`,
          });
          if (this.canViewDeliveries()) {
            void this.router.navigate(['/webhooks', 'deliveries', response.data.id]);
          }
        },
      });
  }

  private toggle(endpoint: WebhookEndpoint): void {
    const status = endpoint.status === 'ENABLED' ? 'DISABLED' : 'ENABLED';
    this.busy.set({ id: endpoint.id, action: 'toggle' });
    this.service
      .updateEndpoint(endpoint.id, { status })
      .pipe(finalize(() => this.busy.set(null)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message);
          this.endpoints.update((rows) =>
            rows.map((row) => (row.id === endpoint.id ? response.data : row)),
          );
        },
      });
  }

  private async rotate(endpoint: WebhookEndpoint): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Rotate the signing secret?',
      message:
        'A new signing secret is generated and shown once. The current secret keeps signing deliveries for a short grace period, so update your receiver soon.',
      confirmLabel: 'Rotate secret',
      cancelLabel: 'Cancel',
      tone: 'warning',
      icon: 'key',
    });
    if (!confirmed) {
      return;
    }
    this.busy.set({ id: endpoint.id, action: 'rotate' });
    this.service
      .rotateSecret(endpoint.id)
      .pipe(finalize(() => this.busy.set(null)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message);
          this.showSecret(response.data, true);
          this.load();
        },
      });
  }

  private async remove(endpoint: WebhookEndpoint): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete this webhook?',
      message:
        'Are you sure you want to delete this webhook? This action cannot be undone. Its delivery history is kept.',
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      tone: 'warning',
      icon: 'trash',
    });
    if (!confirmed) {
      return;
    }
    this.busy.set({ id: endpoint.id, action: 'delete' });
    this.service
      .deleteEndpoint(endpoint.id, { skipErrorToast: true })
      .pipe(finalize(() => this.busy.set(null)))
      .subscribe({
        next: () => {
          this.toaster.success(WEBHOOK_MESSAGES.deleted);
          if (this.revealedSecret()?.endpointUrl === endpoint.url) {
            this.revealedSecret.set(null);
          }
          // Step back when the last row of a page was deleted.
          if (this.endpoints().length === 1 && (this.query().page ?? 1) > 1) {
            this.query.update((query) => ({ ...query, page: (query.page ?? 2) - 1 }));
          }
          this.load();
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          this.toaster.error(WEBHOOK_MESSAGES.deleteFailed, {
            detail:
              apiError.message !== WEBHOOK_MESSAGES.deleteFailed ? apiError.message : undefined,
          });
        },
      });
  }

  private showSecret(endpoint: WebhookEndpointWithSecret, rotated: boolean): void {
    this.revealedSecret.set({ endpointUrl: endpoint.url, secret: endpoint.secret, rotated });
  }
}
