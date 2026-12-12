import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { finalize } from 'rxjs';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfCopyButtonComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfTab,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
  PfTabsComponent,
} from '../shared/components';
import {
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../shared/models/common.model';
import {
  WebhookEndpoint,
  WebhookEndpointListQuery,
  WebhookEndpointWithSecret,
} from '../shared/models/webhook.model';
import { DialogService } from '../shared/services/dialog.service';
import { ToasterService } from '../shared/services/toaster.service';
import { UserService } from '../shared/services/user.service';
import { formatRelativeTime } from '../shared/utils';
import { WebhookDeliveriesComponent } from './webhook-deliveries/webhook-deliveries.component';
import {
  WebhookEndpointFormComponent,
  WebhookEndpointSaved,
} from './webhook-endpoint-form/webhook-endpoint-form.component';
import { WebhookSignatureHelpComponent } from './webhook-signature-help/webhook-signature-help.component';
import { WebhooksService } from './webhooks.service';

export type WebhooksTab = 'endpoints' | 'deliveries' | 'signatures';

const TAB_PATHS: Record<WebhooksTab, string[]> = {
  endpoints: ['/webhooks'],
  deliveries: ['/webhooks', 'deliveries'],
  signatures: ['/webhooks', 'signatures'],
};

interface RevealedSecret {
  endpointUrl: string;
  secret: string;
  rotated: boolean;
}

/** Webhook endpoints, deliveries and the signature guide (tabs = sub-routes). */
@Component({
  selector: 'app-webhooks',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfCopyButtonComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfTableComponent,
    PfTabsComponent,
    WebhookDeliveriesComponent,
    WebhookEndpointFormComponent,
    WebhookSignatureHelpComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhooks.component.html',
  styleUrls: ['./webhooks.component.scss'],
})
export class WebhooksComponent implements OnInit {
  private readonly service = inject(WebhooksService);
  private readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly tab = signal<WebhooksTab>(
    (this.route.snapshot.data['tab'] as WebhooksTab | undefined) ?? 'endpoints',
  );
  protected readonly initialEndpointId = this.route.snapshot.queryParamMap.get('endpointId');

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.webhooks);
  protected readonly canViewDeliveries = this.userService.canViewPage(
    PAGE_PERMISSIONS.webhookDeliveries,
  );
  protected readonly isAllMerchants = this.userService.isAllMerchants;

  protected readonly tabs = computed<PfTab[]>(() => [
    {
      id: 'endpoints',
      label: 'Endpoints',
      icon: 'webhook',
      count: this.pagination()?.totalItems ?? null,
    },
    ...(this.canViewDeliveries
      ? [{ id: 'deliveries', label: 'Deliveries', icon: 'send' } satisfies PfTab]
      : []),
    { id: 'signatures', label: 'Verify signatures', icon: 'shield' },
  ]);

  // Endpoints
  protected readonly loading = signal(false);
  protected readonly endpoints = signal<WebhookEndpoint[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly query = signal<WebhookEndpointListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly eventTypeOptions = signal<SelectOption[]>(this.service.eventTypeOptions([]));
  protected readonly busyEndpointId = signal<string | null>(null);

  // Drawer + one-time secret
  protected readonly formOpen = signal(false);
  protected readonly editing = signal<WebhookEndpoint | null>(null);
  protected readonly revealedSecret = signal<RevealedSecret | null>(null);

  protected readonly columns = computed<PfTableColumn<WebhookEndpoint>[]>(() => [
    { key: 'url', label: 'URL', mono: true, subKey: 'description', copyable: true },
    ...(this.isAllMerchants()
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            type: 'code',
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
      format: (row) => this.deliveryHealth(row),
      hideOn: 'tablet',
    },
    {
      key: 'secretLast4',
      label: 'Secret',
      format: (row) => `whsec_...${row.secretLast4}`,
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
  ]);

  protected readonly actions: PfTableAction<WebhookEndpoint>[] = [
    {
      id: 'deliveries',
      label: 'View deliveries',
      icon: 'send',
      hidden: () => !this.canViewDeliveries,
    },
    { id: 'edit', label: 'Edit', icon: 'edit', hidden: () => !this.canWrite },
    {
      id: 'test',
      label: 'Send test event',
      icon: 'play',
      hidden: () => !this.canWrite,
      disabled: (row) => row.status !== 'ENABLED' || this.busyEndpointId() === row.id,
    },
    {
      id: 'toggle',
      label: 'Disable',
      icon: 'pause',
      hidden: (row) => !this.canWrite || row.status !== 'ENABLED',
      disabled: (row) => this.busyEndpointId() === row.id,
    },
    {
      id: 'toggle',
      label: 'Enable',
      icon: 'play',
      hidden: (row) => !this.canWrite || row.status === 'ENABLED',
      disabled: (row) => this.busyEndpointId() === row.id,
    },
    {
      id: 'rotate',
      label: 'Rotate secret',
      icon: 'key',
      hidden: () => !this.canWrite,
      disabled: (row) => this.busyEndpointId() === row.id,
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: 'trash',
      tone: 'warning',
      hidden: () => !this.canWrite,
      disabled: (row) => this.busyEndpointId() === row.id,
    },
  ];

  ngOnInit(): void {
    if (this.tab() === 'endpoints' || this.tab() === 'deliveries') {
      this.loadEndpoints();
    }
    this.service.listEventTypes().subscribe({
      next: (types) => this.eventTypeOptions.set(this.service.eventTypeOptions(types)),
      error: () => undefined, // the static list stays in place
    });
  }

  protected selectTab(tabId: string): void {
    const tab = tabId as WebhooksTab;
    if (tab !== this.tab() && TAB_PATHS[tab]) {
      void this.router.navigate(TAB_PATHS[tab]);
    }
  }

  // ── Endpoints ────────────────────────────────────────────────────────────

  protected loadEndpoints(): void {
    this.loading.set(true);
    this.loadError.set(null);
    // Deliveries filter needs every endpoint; the endpoints tab pages them.
    const query: WebhookEndpointListQuery =
      this.tab() === 'deliveries' ? { page: 1, limit: 100, sort: '-createdAt' } : this.query();
    this.service
      .listEndpoints(query)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.endpoints.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.endpoints.set([]);
          this.loadError.set(
            error instanceof Error ? error.message : 'Could not load the endpoints',
          );
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.loadEndpoints();
  }

  protected onSort(sort: string): void {
    this.query.update((query) => ({ ...query, sort, page: 1 }));
    this.loadEndpoints();
  }

  protected openCreate(): void {
    this.editing.set(null);
    this.formOpen.set(true);
  }

  protected onSaved(endpoint: WebhookEndpointSaved): void {
    if ('secret' in endpoint && endpoint.secret) {
      this.revealedSecret.set({
        endpointUrl: endpoint.url,
        secret: endpoint.secret,
        rotated: false,
      });
    }
    this.loadEndpoints();
  }

  protected onAction(event: PfTableActionEvent<WebhookEndpoint>): void {
    const endpoint = event.row;
    switch (event.action) {
      case 'deliveries':
        void this.router.navigate(TAB_PATHS.deliveries, {
          queryParams: { endpointId: endpoint.id },
        });
        break;
      case 'edit':
        this.editing.set(endpoint);
        this.formOpen.set(true);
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
    this.busyEndpointId.set(endpoint.id);
    this.service
      .sendTestEvent(endpoint.id)
      .pipe(finalize(() => this.busyEndpointId.set(null)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message, {
            detail: `Delivery ${response.data.id} queued for ${endpoint.url}`,
          });
          if (this.canViewDeliveries) {
            void this.router.navigate(['/webhooks', 'deliveries', response.data.id]);
          }
        },
      });
  }

  private toggle(endpoint: WebhookEndpoint): void {
    const status = endpoint.status === 'ENABLED' ? 'DISABLED' : 'ENABLED';
    this.busyEndpointId.set(endpoint.id);
    this.service
      .updateEndpoint(endpoint.id, { status })
      .pipe(finalize(() => this.busyEndpointId.set(null)))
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
      title: 'Rotate signing secret',
      message:
        'A new secret is generated and shown once. The current secret keeps signing deliveries for a short grace period, so update your receiver soon.',
      confirmLabel: 'Rotate secret',
      tone: 'warning',
      icon: 'key',
    });
    if (!confirmed) {
      return;
    }
    this.busyEndpointId.set(endpoint.id);
    this.service
      .rotateSecret(endpoint.id)
      .pipe(finalize(() => this.busyEndpointId.set(null)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message);
          this.showSecret(response.data, true);
          this.loadEndpoints();
        },
      });
  }

  private async remove(endpoint: WebhookEndpoint): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete endpoint',
      message: `${endpoint.url} stops receiving events. Its delivery history is kept; pending retries end as failed.`,
      confirmLabel: 'Delete endpoint',
      tone: 'warning',
      icon: 'trash',
    });
    if (!confirmed) {
      return;
    }
    this.busyEndpointId.set(endpoint.id);
    this.service
      .deleteEndpoint(endpoint.id)
      .pipe(finalize(() => this.busyEndpointId.set(null)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message);
          if (this.revealedSecret()?.endpointUrl === endpoint.url) {
            this.revealedSecret.set(null);
          }
          this.loadEndpoints();
        },
      });
  }

  private showSecret(endpoint: WebhookEndpointWithSecret, rotated: boolean): void {
    this.revealedSecret.set({ endpointUrl: endpoint.url, secret: endpoint.secret, rotated });
  }

  private deliveryHealth(endpoint: WebhookEndpoint): string {
    if (!endpoint.lastDeliveryAt) {
      return 'No deliveries yet';
    }
    const when = formatRelativeTime(endpoint.lastDeliveryAt);
    return endpoint.consecutiveFailures > 0
      ? `${when} - ${endpoint.consecutiveFailures} failing in a row`
      : `${when} - healthy`;
  }
}
