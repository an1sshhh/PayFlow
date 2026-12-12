import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, timer } from 'rxjs';
import { exhaustMap } from 'rxjs/operators';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfDrawerComponent,
  PfEmptyStateComponent,
  PfIconComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfProgressBarComponent,
  PfStatsWidgetComponent,
  PfSwitchComponent,
  PfTableColumn,
  PfTableComponent,
  badgeLabel,
} from '../shared/components';
import { Gateway } from '../shared/models';
import { DatePipe } from '../shared/pipes';
import { ApiService, DialogService, ToasterService, UserService } from '../shared/services';
import { formatPercent } from '../shared/utils';
import { environment } from '../../environments/environment';
import { GatewayDetailComponent } from './gateway-detail/gateway-detail.component';
import {
  ACQUIRER_ONBOARDING_DOC,
  DEFAULT_METRIC_WINDOW,
  GatewayComparisonRow,
  GatewayConfigService,
  GatewayOverview,
} from './gateway-config.service';

/**
 * Gateway configuration: the acquirers the API registers (today one, in test mode) with their
 * credential state as the API reports it, live state (enabled, health, circuit breaker, rolling
 * success rate, latency), fees and priority. The detail drawer holds the metrics chart and, for
 * platform admins, the fee / limit configuration. New acquirers are onboarded in the API's code.
 */
@Component({
  selector: 'app-gateway-config',
  standalone: true,
  imports: [
    GatewayDetailComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfDrawerComponent,
    PfEmptyStateComponent,
    PfIconComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfProgressBarComponent,
    PfStatsWidgetComponent,
    PfSwitchComponent,
    PfTableComponent,
    DatePipe,
  ],
  templateUrl: './gateway-config.component.html',
  styleUrls: ['./gateway-config.component.scss'],
})
export class GatewayConfigComponent implements OnInit {
  protected readonly service = inject(GatewayConfigService);
  private readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.gatewayConfig);
  protected readonly windowMinutes = DEFAULT_METRIC_WINDOW;
  protected readonly badgeLabel = badgeLabel;
  protected readonly onboardingDoc = ACQUIRER_ONBOARDING_DOC;

  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly overviews = signal<GatewayOverview[]>([]);
  protected readonly live = signal(true);
  protected readonly lastUpdated = signal<Date | null>(null);
  protected readonly toggling = signal<string | null>(null);

  protected readonly drawerOpen = signal(false);
  protected readonly selectedCode = signal<string | null>(null);
  protected readonly selectedGateway = computed(
    () =>
      this.overviews().find((item) => item.gateway.code === this.selectedCode())?.gateway ?? null,
  );

  protected readonly rows = computed(() => this.service.comparisonRows(this.overviews()));
  protected readonly stats = computed(() => {
    const gateways = this.overviews().map((item) => item.gateway);
    return {
      total: gateways.length,
      enabled: gateways.filter((gateway) => gateway.enabled).length,
      up: gateways.filter((gateway) => gateway.enabled && gateway.health?.status === 'UP').length,
      attention: gateways.filter(
        (gateway) => gateway.health?.status === 'DEGRADED' || gateway.health?.status === 'DOWN',
      ).length,
      openCircuits: gateways.filter((gateway) => gateway.circuit?.state !== 'CLOSED').length,
      configured: gateways.filter((gateway) => gateway.configuration?.configured === true).length,
    };
  });

  protected readonly columns: PfTableColumn<GatewayComparisonRow>[] = [
    { key: 'name', label: 'Gateway', subKey: 'code' },
    { key: 'enabled', label: 'State', type: 'badge', badgeDomain: 'enabled' },
    { key: 'configuration', label: 'Credentials', type: 'badge', badgeDomain: 'acquirer' },
    { key: 'health', label: 'Health', type: 'badge', badgeDomain: 'gateway-health' },
    { key: 'circuit', label: 'Circuit', type: 'badge', badgeDomain: 'circuit', hideOn: 'mobile' },
    {
      key: 'successRate',
      label: 'Success rate',
      type: 'percent',
      align: 'right',
      emptyText: 'No data',
    },
    {
      key: 'avgLatencyMs',
      label: 'Avg latency',
      align: 'right',
      format: (row) => (row.avgLatencyMs === null ? '-' : `${row.avgLatencyMs} ms`),
      hideOn: 'mobile',
    },
    { key: 'attempts', label: 'Attempts', type: 'number', align: 'right', hideOn: 'tablet' },
    { key: 'cardFee', label: 'Card fee', hideOn: 'tablet' },
    { key: 'upiFee', label: 'UPI fee', hideOn: 'tablet' },
    { key: 'priority', label: 'Priority', type: 'number', align: 'right' },
  ];

  private pollSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.startPolling();
  }

  protected reload(): void {
    this.loading.set(true);
    this.fetch(false);
  }

  protected setLive(live: boolean): void {
    this.live.set(live);
    if (live) {
      this.startPolling();
    } else {
      this.pollSubscription?.unsubscribe();
      this.pollSubscription = null;
    }
  }

  protected open(code: string): void {
    this.selectedCode.set(code);
    this.drawerOpen.set(true);
  }

  protected openRow(row: GatewayComparisonRow): void {
    this.open(row.code);
  }

  /** The detail drawer changed a gateway: replace it in the list. */
  protected onGatewayChanged(gateway: Gateway): void {
    this.overviews.update((items) =>
      items.map((item) => (item.gateway.code === gateway.code ? { ...item, gateway } : item)),
    );
  }

  protected async toggleEnabled(gateway: Gateway, enabled: boolean): Promise<void> {
    if (!this.canWrite || enabled === gateway.enabled) {
      return;
    }
    const confirmed = await this.dialog.confirm(
      enabled
        ? {
            title: `Enable ${gateway.name}`,
            message: 'New payments can be routed to this gateway again.',
            confirmLabel: 'Enable',
          }
        : {
            title: `Disable ${gateway.name}`,
            message:
              'Smart routing stops sending new payments to this gateway. Payments already on it are not affected.',
            confirmLabel: 'Disable',
            tone: 'warning',
          },
    );
    if (!confirmed) {
      return;
    }
    this.toggling.set(gateway.code);
    this.service.update(gateway.code, { enabled }).subscribe({
      next: (response) => {
        this.toggling.set(null);
        this.onGatewayChanged(response.data);
        this.toaster.success(response.message || `${gateway.name} updated`);
      },
      error: (error: unknown) => {
        this.toggling.set(null);
        this.toaster.error(ApiService.toApiError(error).message);
      },
    });
  }

  protected successRateText(item: GatewayOverview): string {
    return item.metrics ? formatPercent(item.metrics.totals.smoothedSuccessRate) : '-';
  }

  protected successRateValue(item: GatewayOverview): number {
    return item.metrics ? Math.round(item.metrics.totals.smoothedSuccessRate * 1000) / 10 : 0;
  }

  protected successTone(item: GatewayOverview): 'success' | 'warning' | 'navy' {
    const rate = item.metrics?.totals.smoothedSuccessRate ?? 1;
    if (rate >= 0.85) {
      return 'success';
    }
    return rate >= 0.6 ? 'warning' : 'navy';
  }

  private startPolling(): void {
    this.pollSubscription?.unsubscribe();
    this.pollSubscription = timer(0, environment.pollIntervalMs)
      .pipe(
        exhaustMap((tick) => {
          const quiet = tick > 0;
          return this.service.listWithMetrics(this.windowMinutes, quiet);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (overviews) => this.applyOverviews(overviews),
        error: (error: unknown) => this.applyError(error),
      });
  }

  private fetch(quiet: boolean): void {
    this.service
      .listWithMetrics(this.windowMinutes, quiet)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (overviews) => this.applyOverviews(overviews),
        error: (error: unknown) => this.applyError(error),
      });
  }

  private applyOverviews(overviews: GatewayOverview[]): void {
    this.overviews.set(overviews);
    this.loadError.set(null);
    this.loading.set(false);
    this.lastUpdated.set(new Date());
  }

  private applyError(error: unknown): void {
    this.loading.set(false);
    this.loadError.set(ApiService.toApiError(error).message);
    // A failed refresh stops live updates; "Retry" starts them again.
    this.live.set(false);
    this.pollSubscription = null;
  }

  protected retry(): void {
    this.loading.set(this.overviews().length === 0);
    this.live.set(true);
    this.startPolling();
  }
}
