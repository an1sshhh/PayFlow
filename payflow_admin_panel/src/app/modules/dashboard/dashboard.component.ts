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
import { Router } from '@angular/router';
import { Subscription, exhaustMap, timer } from 'rxjs';

import { PAGE_PERMISSIONS } from '../../app.permissions';
import {
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfSelectValue,
  PfSwitchComponent,
} from '../../shared/components';
import { Currency } from '../../shared/models';
import { DatePipe } from '../../shared/pipes';
import { UserService } from '../../shared/services';
import { environment } from '../../../environments/environment';
import { DashboardKpisComponent } from './component/dashboard-kpis/dashboard-kpis.component';
import { DashboardStatusMixComponent } from './component/dashboard-status-mix/dashboard-status-mix.component';
import { DashboardTrendComponent } from './component/dashboard-trend/dashboard-trend.component';
import { GatewayHealthStripComponent } from './component/gateway-health-strip/gateway-health-strip.component';
import { GatewayPerformanceComponent } from './component/gateway-performance/gateway-performance.component';
import { RecentPaymentsComponent } from './component/recent-payments/recent-payments.component';
import {
  DASHBOARD_CURRENCY_OPTIONS,
  DASHBOARD_RANGES,
  DashboardData,
  DashboardRange,
  DashboardRangeId,
  DashboardService,
  Section,
} from './dashboard.service';

const SECTION_KEYS = [
  'overview',
  'timeseries',
  'gateways',
  'methods',
  'failures',
  'recent',
] as const;

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    DatePipe,
    DashboardKpisComponent,
    DashboardStatusMixComponent,
    DashboardTrendComponent,
    GatewayHealthStripComponent,
    GatewayPerformanceComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfSwitchComponent,
    RecentPaymentsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss'],
})
export class DashboardComponent implements OnInit {
  private readonly service = inject(DashboardService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly userService = inject(UserService);

  protected readonly ranges = DASHBOARD_RANGES;
  protected readonly currencyOptions = DASHBOARD_CURRENCY_OPTIONS;
  protected readonly refreshSeconds = Math.round(environment.pollIntervalMs / 1000);

  protected readonly range = signal<DashboardRange>(DASHBOARD_RANGES[0]);
  protected readonly currency = signal<Currency>('INR');
  protected readonly live = signal(true);
  protected readonly loading = signal(false);
  protected readonly refreshing = signal(false);
  protected readonly data = signal<DashboardData | null>(null);
  protected readonly lastUpdated = signal<string | null>(null);
  private refreshSubscription: Subscription | null = null;
  private loadSubscription: Subscription | null = null;

  protected readonly canTestPayment = this.userService.canWritePage(PAGE_PERMISSIONS.testPayment);
  protected readonly canSeeLedger = this.userService.canViewPage(PAGE_PERMISSIONS.ledger);
  protected readonly canSeeGatewayConfig = this.userService.canViewPage(
    PAGE_PERMISSIONS.gatewayConfig,
  );
  protected readonly showMerchant = this.userService.isAllMerchants();

  protected readonly scopeLabel = computed(() =>
    this.userService.isAllMerchants()
      ? 'All merchants'
      : this.userService.activeMerchantName() || 'Your merchant',
  );
  protected readonly subtitle = computed(
    () => `${this.scopeLabel()} | ${this.range().label} | ${this.currency()}`,
  );
  protected readonly initialLoading = computed(() => this.loading() && !this.data());

  protected readonly overview = computed(() => this.data()?.overview.data ?? null);
  protected readonly kpis = computed(() =>
    this.service.kpis(this.overview(), this.range(), this.canSeeLedger),
  );
  protected readonly trend = computed(() => {
    const points = this.data()?.timeseries.data;
    return points ? this.service.trend(points, this.range().interval) : null;
  });
  protected readonly gatewayRows = computed(() =>
    this.service.gatewayRows(this.data()?.gateways.data ?? null),
  );
  protected readonly statusSlices = computed(() => this.service.statusSlices(this.overview()));
  protected readonly methodCategories = computed(() =>
    this.service.methodCategories(this.data()?.methods.data ?? null),
  );
  protected readonly methodSeries = computed(() =>
    this.service.methodSeries(this.data()?.methods.data ?? null),
  );
  protected readonly failures = computed(() => this.data()?.failures.data ?? []);
  protected readonly recent = computed(() => this.data()?.recent.data ?? []);
  protected readonly gatewaysDown = computed(() =>
    this.gatewayRows().filter((row) => row.healthStatus === 'DOWN' || row.circuitState === 'OPEN'),
  );
  /** Every section failed: the API is probably unreachable. */
  protected readonly allFailed = computed(() => {
    const data = this.data();
    return (
      !!data && SECTION_KEYS.every((key) => data[key].error !== null && data[key].data === null)
    );
  });
  protected readonly overviewError = computed(() => this.data()?.overview.error ?? null);

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    // A range / currency change supersedes any load or refresh still running.
    this.loadSubscription?.unsubscribe();
    this.refreshSubscription?.unsubscribe();
    this.refreshing.set(false);
    this.loading.set(true);
    this.loadSubscription = this.service
      .load(this.range(), this.currency())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((data) => {
        this.data.set(data);
        this.loading.set(false);
        this.lastUpdated.set(new Date().toISOString());
        this.scheduleRefresh();
      });
  }

  protected selectRange(id: DashboardRangeId): void {
    const range = DASHBOARD_RANGES.find((item) => item.id === id);
    if (!range || range.id === this.range().id) {
      return;
    }
    this.range.set(range);
    this.data.set(null);
    this.load();
  }

  protected selectCurrency(value: PfSelectValue): void {
    const currency = (value ?? 'INR') as Currency;
    if (currency === this.currency()) {
      return;
    }
    this.currency.set(currency);
    this.data.set(null);
    this.load();
  }

  protected toggleLive(enabled: boolean): void {
    this.live.set(enabled);
    this.scheduleRefresh();
  }

  protected newTestPayment(): void {
    void this.router.navigate(['/transactions', 'new']);
  }

  /** Silent periodic refresh: keeps the previous data of a section that fails to refresh. */
  private scheduleRefresh(): void {
    this.refreshSubscription?.unsubscribe();
    this.refreshSubscription = null;
    if (!this.live()) {
      return;
    }
    this.refreshSubscription = timer(environment.pollIntervalMs, environment.pollIntervalMs)
      .pipe(
        exhaustMap(() => {
          this.refreshing.set(true);
          return this.service.load(this.range(), this.currency());
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((fresh) => {
        this.refreshing.set(false);
        const previous = this.data();
        this.data.set(previous ? this.merge(previous, fresh) : fresh);
        this.lastUpdated.set(new Date().toISOString());
      });
  }

  private merge(previous: DashboardData, fresh: DashboardData): DashboardData {
    const keep = <T>(old: Section<T>, next: Section<T>): Section<T> =>
      next.data === null && old.data !== null ? { data: old.data, error: next.error } : next;
    return {
      overview: keep(previous.overview, fresh.overview),
      timeseries: keep(previous.timeseries, fresh.timeseries),
      gateways: keep(previous.gateways, fresh.gateways),
      methods: keep(previous.methods, fresh.methods),
      failures: keep(previous.failures, fresh.failures),
      recent: keep(previous.recent, fresh.recent),
    };
  }
}
