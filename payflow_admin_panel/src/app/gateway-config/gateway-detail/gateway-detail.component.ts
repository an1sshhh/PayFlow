import {
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfChartComponent,
  PfListItem,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfStatsWidgetComponent,
  PfTab,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTabsComponent,
} from '../../shared/components';
import {
  Gateway,
  GatewayDowntime,
  GatewayMethodMetric,
  GatewayMetrics,
  PAYMENT_METHOD_OPTIONS,
  PageChangeEvent,
  Pagination,
  PaymentMethod,
  SelectOption,
} from '../../shared/models';
import { ApiService, DialogService, ToasterService } from '../../shared/services';
import { formatDuration, formatPercent } from '../../shared/utils';
import { GatewaySettingsComponent } from '../gateway-settings/gateway-settings.component';
import {
  DEFAULT_METRIC_WINDOW,
  GatewayConfigService,
  METRIC_WINDOW_OPTIONS,
  methodLabel,
} from '../gateway-config.service';

type DetailTab = 'performance' | 'configuration' | 'downtimes';

/** Content of the gateway drawer: credential state, performance metrics, fees and limits, downtimes. */
@Component({
  selector: 'app-gateway-detail',
  standalone: true,
  imports: [
    GatewaySettingsComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfChartComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfStatsWidgetComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTabsComponent,
  ],
  templateUrl: './gateway-detail.component.html',
  styleUrls: ['./gateway-detail.component.scss'],
})
export class GatewayDetailComponent {
  private readonly service = inject(GatewayConfigService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);

  readonly gateway = input.required<Gateway>();
  readonly canWrite = input<boolean>(false);
  readonly changed = output<Gateway>();

  protected readonly tabs: PfTab[] = [
    { id: 'performance', label: 'Performance', icon: 'trending-up' },
    { id: 'configuration', label: 'Fees and limits', icon: 'percent' },
    { id: 'downtimes', label: 'Downtimes', icon: 'clock' },
  ];
  protected readonly activeTab = signal<DetailTab>('performance');

  // ── Credentials (as the API reports them; never a secret) ──────────────
  protected readonly config = computed(() => this.service.configurationView(this.gateway()));
  protected readonly configItems = computed<PfListItem[]>(() => {
    const config = this.config();
    return [
      { label: 'Credentials', value: config.key, type: 'badge', badgeDomain: 'acquirer' },
      { label: 'Mode', value: config.modeLabel },
      { label: 'Webhook signing secret', value: config.webhookSecretLabel },
      { label: 'Gateway code', value: this.gateway().code, type: 'code' },
    ];
  });

  // ── Performance ─────────────────────────────────────────────────────────
  protected readonly windowOptions = METRIC_WINDOW_OPTIONS;
  protected readonly methodOptions: SelectOption<PaymentMethod | null>[] = [
    { value: null, label: 'All methods' },
    ...PAYMENT_METHOD_OPTIONS,
  ];
  protected readonly windowMinutes = signal(DEFAULT_METRIC_WINDOW);
  protected readonly method = signal<PaymentMethod | null>(null);
  protected readonly metrics = signal<GatewayMetrics | null>(null);
  protected readonly metricsLoading = signal(false);
  protected readonly metricsError = signal<string | null>(null);
  protected readonly chart = computed(() => this.service.metricsChart(this.metrics()));
  protected readonly methodColumns: PfTableColumn<GatewayMethodMetric>[] = [
    { key: 'method', label: 'Method', format: (row) => methodLabel(row.method) },
    { key: 'attempts', label: 'Attempts', type: 'number', align: 'right' },
    { key: 'success', label: 'Successful', type: 'number', align: 'right' },
    { key: 'successRate', label: 'Success rate', type: 'percent', align: 'right' },
    {
      key: 'avgLatencyMs',
      label: 'Avg latency',
      align: 'right',
      format: (row) => `${row.avgLatencyMs} ms`,
    },
  ];

  protected readonly stateItems = computed<PfListItem[]>(() => {
    const gateway = this.gateway();
    const health = gateway.health;
    const circuit = gateway.circuit;
    return [
      { label: 'Health', value: health.status, type: 'badge', badgeDomain: 'gateway-health' },
      { label: 'Circuit breaker', value: circuit.state, type: 'badge', badgeDomain: 'circuit' },
      { label: 'Last health check', value: health.lastCheckedAt, type: 'date' },
      {
        label: 'Last probe latency',
        value: health.lastLatencyMs === null ? null : `${health.lastLatencyMs} ms`,
      },
      {
        label: 'Consecutive failures',
        value: `${health.consecutiveFailures} (health) / ${circuit.consecutiveFailures} (circuit)`,
      },
      { label: 'Circuit opened', value: circuit.openedAt, type: 'date' },
      { label: 'Next probe', value: circuit.nextProbeAt, type: 'date' },
      { label: 'Last error', value: health.lastError ?? circuit.reason },
    ];
  });

  // ── Downtimes ───────────────────────────────────────────────────────────
  protected readonly downtimes = signal<GatewayDowntime[]>([]);
  protected readonly downtimesLoading = signal(false);
  protected readonly downtimesPagination = signal<Pagination | null>(null);
  private downtimesQuery: PageChangeEvent = { page: 1, limit: 10 };
  private downtimesLoadedFor: string | null = null;
  protected readonly downtimeColumns: PfTableColumn<GatewayDowntime>[] = [
    { key: 'isOpen', label: 'State' },
    { key: 'startedAt', label: 'Started', type: 'date', dateFormat: 'precise' },
    {
      key: 'durationMs',
      label: 'Duration',
      format: (row) => (row.isOpen ? 'ongoing' : formatDuration(row.durationMs)),
    },
    { key: 'detectedBy', label: 'Detected by', format: (row) => this.detectedByLabel(row) },
    { key: 'reason', label: 'Reason', subKey: 'lastError', hideOn: 'mobile' },
    { key: 'failureCount', label: 'Failures', type: 'number', align: 'right', hideOn: 'mobile' },
  ];

  // ── Admin actions ───────────────────────────────────────────────────────
  protected readonly checking = signal(false);
  protected readonly resettingCircuit = signal(false);

  private metricsSubscription: Subscription | null = null;

  constructor() {
    // Load the metrics again when another gateway is shown in the drawer.
    effect(() => {
      const code = this.gateway().code;
      untracked(() => {
        if (this.metrics()?.gatewayCode !== code) {
          this.loadMetrics();
          this.downtimesLoadedFor = null;
          if (this.activeTab() === 'downtimes') {
            this.loadDowntimes();
          }
        }
      });
    });
  }

  protected selectTab(tab: string): void {
    this.activeTab.set(tab as DetailTab);
    if (tab === 'downtimes' && this.downtimesLoadedFor !== this.gateway().code) {
      this.loadDowntimes();
    }
  }

  protected setWindow(value: string | number | boolean | null): void {
    this.windowMinutes.set(Number(value) || DEFAULT_METRIC_WINDOW);
    this.loadMetrics();
  }

  protected setMethod(value: string | number | boolean | null): void {
    this.method.set(typeof value === 'string' && value ? (value as PaymentMethod) : null);
    this.loadMetrics();
  }

  protected loadMetrics(): void {
    this.metricsSubscription?.unsubscribe();
    this.metricsLoading.set(true);
    this.metricsError.set(null);
    const method = this.method();
    this.metricsSubscription = this.service
      .metrics(
        this.gateway().code,
        { windowMinutes: this.windowMinutes(), ...(method ? { method } : {}) },
        true,
      )
      .pipe(finalize(() => this.metricsLoading.set(false)))
      .subscribe({
        next: (metrics) => this.metrics.set(metrics),
        error: (error: unknown) => {
          this.metrics.set(null);
          this.metricsError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected loadDowntimes(): void {
    const code = this.gateway().code;
    this.downtimesLoading.set(true);
    this.service
      .downtimes(code, { ...this.downtimesQuery, sort: '-startedAt' })
      .pipe(finalize(() => this.downtimesLoading.set(false)))
      .subscribe({
        next: (response) => {
          this.downtimes.set(response.data);
          this.downtimesPagination.set(response.pagination ?? null);
          this.downtimesLoadedFor = code;
        },
        error: () => this.downtimes.set([]),
      });
  }

  protected onDowntimesPage(event: PageChangeEvent): void {
    this.downtimesQuery = event;
    this.loadDowntimes();
  }

  protected runHealthCheck(): void {
    this.checking.set(true);
    this.service
      .healthCheck(this.gateway().code)
      .pipe(finalize(() => this.checking.set(false)))
      .subscribe({
        next: (response) => {
          const { gateway, probe } = response.data;
          this.changed.emit(gateway);
          if (probe.healthy) {
            this.toaster.success(`Probe succeeded in ${probe.latencyMs ?? '-'} ms`, {
              title: 'Health check',
            });
          } else {
            this.toaster.warning(probe.error ?? 'The gateway did not answer the probe', {
              title: 'Health check failed',
            });
          }
        },
      });
  }

  protected async resetCircuit(): Promise<void> {
    const gateway = this.gateway();
    const confirmed = await this.dialog.confirm({
      title: 'Reset circuit breaker',
      message: `The circuit of ${gateway.name} is closed and its failure counters are cleared. Smart routing will send traffic to it at once.`,
      confirmLabel: 'Reset circuit',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.resettingCircuit.set(true);
    this.service
      .resetCircuit(gateway.code)
      .pipe(finalize(() => this.resettingCircuit.set(false)))
      .subscribe({
        next: (response) => {
          this.changed.emit(response.data);
          this.toaster.success(response.message || 'Circuit reset');
        },
      });
  }

  protected onChanged(gateway: Gateway): void {
    this.changed.emit(gateway);
  }

  protected percent(value: number | null | undefined): string {
    return formatPercent(value);
  }

  private detectedByLabel(row: GatewayDowntime): string {
    switch (row.detectedBy) {
      case 'CIRCUIT_BREAKER':
        return 'Circuit breaker';
      case 'HEALTH_CHECK':
        return 'Health check';
      default:
        return 'Manual';
    }
  }
}
