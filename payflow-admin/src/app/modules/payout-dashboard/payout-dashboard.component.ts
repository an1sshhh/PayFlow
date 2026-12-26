import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { Subject, takeUntil } from 'rxjs';
import { VmsChartCardComponent } from '../../shared/components/data-components/vms-charts/vms-chart-card.component';
import { VmsDashboardFiltersComponent, DashboardFilter } from '../../shared/components/data-components/vms-charts/vms-dashboard-filters.component';
import { VmsSearchBarComponent } from '../../shared/components/forms-components/vms-search-bar/vms-search-bar.component';
import { VmsDatePickerComponent } from '../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsModalComponent } from '../../shared/components/layout-components/vms-modal/vms-modal.component';
import { PayoutDashboardDetailsComponent } from './component/payout-dashboard-details/payout-dashboard-details.component';
import { ApiService } from '../../shared/services/api.service';
import type { EChartsOption } from 'echarts';
import { FormsModule } from '@angular/forms';
import moment from 'moment-timezone';

interface SummaryFacet {
  totalCount?: number;
  amount?: number;
  count?: number;
  failedCount?: number;
  successRate?: number;
}

@Component({
  selector: 'app-payout-dashboard',
  standalone: true,
  imports: [
    FormsModule,
    CommonModule,
    VmsChartCardComponent,
    VmsDashboardFiltersComponent,
    VmsSearchBarComponent,
    VmsDatePickerComponent,
    VmsButtonComponent,
    VmsModalComponent,
    PayoutDashboardDetailsComponent
  ],
  providers: [DatePipe],
  templateUrl: './payout-dashboard.component.html',
  styleUrls: ['./payout-dashboard.component.scss']
})
export class PayoutDashboardComponent implements OnInit, OnDestroy {
  private readonly datePipe = inject(DatePipe);
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly timezone = 'Asia/Kolkata';
  private readonly destroy$ = new Subject<void>();

  private readonly BRAND_BLUE = '#1A5FBE';

  /** Set by the "Show dashboard" button. Until then the page makes no API
   * call at all and renders only the heading + button (same behaviour as the
   * Program dashboard). */
  started = false;
  isLoading = false;
  hasError = false;
  /** Query of the last request, so Retry repeats exactly that range. */
  private lastQuery = '';
  currencySymbol = '';
  today = 'Today';

  kpiCards: Array<{ label: string; value: string; variant: string; icon: string; deltaPct: number | null; up: boolean; deltaLabel: string }> = [];
  successGaugeOptions: EChartsOption = {};
  statusDonutOptions: EChartsOption = {};
  acquirerDonutOptions: EChartsOption = {};
  currencyDonutOptions: EChartsOption = {};
  rangeChartOptions: EChartsOption = {};

  statusLegend: Array<{ name: string; count: number; amount: number; color: string; share: number }> = [];
  acquirerLegend: Array<{ name: string; amount: number; color: string; share: number }> = [];
  currencyLegend: Array<{ name: string; count: number; amount: number; color: string; share: number }> = [];
  merchantCollection: any[] = [];

  cardData = {
    yesterday: { amount: 0, count: 0, failedCount: 0 },
    dayBeforeYesterday: { amount: 0, failedCount: 0 },
    month: { amount: 0, count: 0 },
    lastMonth: { amount: 0, count: 0 }
  };

  dashboardFiltersData = {
    title: 'Duration',
    filters: [
      {
        label: 'Time Period',
        type: 'dropdown' as const,
        placeholder: 'Select period',
        options: [
          { label: 'Today', value: 'today', selected: true },
          { label: 'Yesterday', value: 'yesterday', selected: false },
          { label: 'This Week', value: 'week', selected: false },
          { label: 'This Month', value: 'month', selected: false },
          { label: 'Custom Range', value: 'custom', selected: false }
        ]
      }
    ] as DashboardFilter[],
    showExport: false
  };

  openCustomDatePickerModal = false;
  filterCustomeDate: { start_date: string; end_date: string } = {
    start_date: this.getTodayDateString(),
    end_date: this.getTodayDateString()
  };
  todayMaxDate: Date = new Date();
  maxDateFromToday: any = new Date();
  minDateEndToday: any = new Date();

  showDetailsModal = false;
  selectedTransactionId: string | null = null;

  ngOnInit(): void {
    // Intentionally empty: nothing is fetched until the user clicks
    // "Show dashboard" (see showDashboard()).
  }

  /** The "Show dashboard" button: first load (today), then reveal the page. */
  showDashboard(): void {
    if (this.started) return;
    this.started = true;
    this.loadDashboardData();
  }

  retry(): void {
    this.loadDashboardData(this.lastQuery);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private loadDashboardData(queryString: string = ''): void {
    this.isLoading = true;
    this.hasError = false;
    this.lastQuery = queryString;
    const API_URL = `/base/filter/payout/count/statistics?${queryString}`;

    this.ApiService.get(API_URL).pipe(takeUntil(this.destroy$)).subscribe({
      next: (response: any) => this.updateDashboardWithResponse(response),
      // `complete` never runs after an error, so the loader must be cleared
      // here too — otherwise a failed request left the spinner up forever.
      error: (error: any) => {
        console.error('Error fetching payout dashboard data:', error);
        this.isLoading = false;
        this.hasError = true;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  private updateDashboardWithResponse(response: any): void {
    this.currencySymbol = response.currency?.symbol || '';

    this.cardData = {
      yesterday: { amount: response.yesterday?.amount ?? 0, count: response.yesterday?.count ?? 0, failedCount: response.yesterday?.failedCount ?? 0 },
      dayBeforeYesterday: { amount: response.dayBeforeYesterday?.amount ?? 0, failedCount: response.dayBeforeYesterday?.failedCount ?? 0 },
      month: { amount: response.month?.amount ?? 0, count: response.month?.count ?? 0 },
      lastMonth: { amount: response.lastMonth?.amount ?? 0, count: response.lastMonth?.count ?? 0 }
    };

    this.merchantCollection = response.merchant_collection?.length ? response.merchant_collection : [];

    this.buildRangeChart(response.dateRangeStatisticsData || []);
    this.successGaugeOptions = this.buildSuccessGauge(Number(response.range?.successRate ?? 0));
    this.buildStatusDonut(response.status || []);
    this.buildAcquirerDonut(response.acquirer_collection || []);
    this.buildCurrencyDonut(this.merchantCollection);
    this.buildKpiCards(response);

    this.cdr.detectChanges();
  }

  // ----- Shared helpers -----

  private money(paise: number): string {
    return `${this.currencySymbol || ''} ${((paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  }

  private delta(left: number, right: number): { deltaPct: number | null; up: boolean } {
    if (!right || right <= 0) {
      return { deltaPct: null, up: left >= 0 };
    }
    const pct = ((left - right) / right) * 100;
    return { deltaPct: pct, up: pct >= 0 };
  }

  formatDelta(pct: number | null): string {
    if (pct === null) return '—';
    return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
  }

  private buildKpiCards(response: any): void {
    const range: SummaryFacet = response.range || {};
    const yest = this.cardData.yesterday;

    const rangeAmount = range.amount ?? 0;
    const rangeCount = range.count ?? 0;
    const rangeFailed = range.failedCount ?? 0;
    const rate = Number(range.successRate ?? 0);

    const rateArr = response.lastMonthSuccessRateData || [];
    const prevRate = rateArr.length ? Number(rateArr[rateArr.length - 1].success_rate) : 0;

    const amtDelta = this.delta(rangeAmount, yest.amount);
    const countDelta = this.delta(rangeCount, yest.count);
    const rateDelta = this.delta(rate, prevRate);
    const failedDelta = this.delta(rangeFailed, yest.failedCount);

    this.kpiCards = [
      { label: 'TOTAL PAYOUT VOLUME', value: this.money(rangeAmount), variant: 'accent', icon: 'fa-money-bill-transfer', deltaLabel: 'vs yesterday', ...amtDelta },
      { label: 'SUCCESSFUL PAYOUTS', value: rangeCount.toLocaleString('en-IN'), variant: 'green', icon: 'fa-circle-check', deltaLabel: 'vs yesterday', ...countDelta },
      { label: 'SUCCESS RATE', value: `${rate.toFixed(2)}%`, variant: 'rate', icon: 'fa-chart-line', deltaLabel: 'vs 30-day', ...rateDelta },
      { label: 'FAILED PAYOUTS', value: rangeFailed.toLocaleString('en-IN'), variant: 'tax', icon: 'fa-triangle-exclamation', deltaLabel: 'vs yesterday', ...failedDelta }
    ];
  }

  private mapStatusColor(id: string): string {
    const s = (id || '').toUpperCase();
    if (s === 'SUCCESS') return '#3CB371';
    if (['FAIL', 'FAILED', 'REJECTED', 'REJECT'].includes(s)) return '#E22727';
    if (['PENDING', 'INPROGRESS', 'ACCEPTED'].includes(s)) return 'rgba(26, 95, 190, 0.6)';
    if (s === 'CREATED') return this.BRAND_BLUE;
    return '#A9A9A9';
  }

  private readonly STATUS_ORDER = ['CREATED', 'PENDING', 'ACCEPTED', 'INPROGRESS', 'SUCCESS', 'FAIL', 'FAILED', 'REJECTED', 'REJECT'];

  private buildStatusDonut(status: any[]): void {
    const list = (status || []).slice().sort((a, b) => {
      const ia = this.STATUS_ORDER.indexOf(a._id); const ib = this.STATUS_ORDER.indexOf(b._id);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const total = list.reduce((sum, s) => sum + (s.count || 0), 0);

    this.statusLegend = list.map(s => ({
      name: s._id,
      count: s.count || 0,
      amount: s.amount || 0,
      color: this.mapStatusColor(s._id),
      share: total ? ((s.count || 0) / total) * 100 : 0
    }));

    this.statusDonutOptions = this.donutOption(
      list.map(s => ({ name: s._id, value: s.count || 0, itemStyle: { color: this.mapStatusColor(s._id) } })),
      total.toLocaleString('en-IN'),
      'Total Payouts',
      (v: any) => `${Number(v).toLocaleString('en-IN')} payouts`
    );
  }

  private donutOption(
    data: Array<{ name: string; value: number; itemStyle: { color: string } }>,
    centerText: string,
    centerSub: string,
    valueFormatter: (v: any) => string
  ): EChartsOption {
    return {
      tooltip: {
        trigger: 'item' as const,
        backgroundColor: '#0D1B2A',
        borderWidth: 0,
        textStyle: { color: '#fff', fontFamily: 'Arial', fontSize: 12 },
        valueFormatter
      },
      title: {
        text: centerText,
        subtext: centerSub,
        left: 'center',
        top: '40%',
        textStyle: { fontSize: 18, fontWeight: 700, color: '#0D1B2A', fontFamily: 'Arial' },
        subtextStyle: { fontSize: 11, color: '#505050', fontFamily: 'Arial' }
      },
      series: [{
        type: 'pie' as const,
        radius: ['58%', '80%'],
        center: ['50%', '50%'],
        padAngle: 2,
        itemStyle: { borderRadius: 6, borderColor: '#fff', borderWidth: 2 },
        label: { show: false },
        labelLine: { show: false },
        emphasis: { scale: true, scaleSize: 6 },
        data
      }],
      animationDuration: 600,
      animationEasing: 'cubicOut' as const
    } as EChartsOption;
  }

  private buildAcquirerDonut(acquirers: any[]): void {
    const ramp = [this.BRAND_BLUE, '#3CB371', '#14488F', '#4B85D6', '#82AEE6', '#0D1B2A'];
    const list = (acquirers || []).map((a, i) => ({
      name: this.toTitleCase(a?.name) || 'N/A',
      value: Number(((a?.amount || 0) / 100).toFixed(2)),
      color: ramp[i % ramp.length]
    }));
    const total = list.reduce((sum, a) => sum + a.value, 0);

    this.acquirerLegend = list.map(a => ({
      name: a.name, amount: a.value, color: a.color,
      share: total ? (a.value / total) * 100 : 0
    }));

    this.acquirerDonutOptions = this.donutOption(
      list.map(a => ({ name: a.name, value: a.value, itemStyle: { color: a.color } })),
      `${this.currencySymbol || ''} ${total.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`,
      'Total',
      (v: any) => `${this.currencySymbol || ''} ${Number(v).toLocaleString('en-IN')}`
    );
  }

  private buildCurrencyDonut(merchants: any[]): void {
    const ramp = [this.BRAND_BLUE, '#3CB371', '#14488F', '#4B85D6', '#82AEE6', '#0D1B2A'];
    const map = new Map<string, { count: number; amount: number }>();
    (merchants || []).forEach(m => {
      const cur = (m.merchant_data?.basecurrency || this.currencySymbol || 'N/A').toString().toUpperCase();
      const entry = map.get(cur) || { count: 0, amount: 0 };
      entry.count += 1;
      entry.amount += (m.amount || 0);
      map.set(cur, entry);
    });

    const entries = Array.from(map.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .map(([name, v], i) => ({ name, count: v.count, amount: v.amount, color: ramp[i % ramp.length] }));
    const totalMerchants = entries.reduce((s, e) => s + e.count, 0);

    this.currencyLegend = entries.map(e => ({
      name: e.name, count: e.count, amount: e.amount, color: e.color,
      share: totalMerchants ? (e.count / totalMerchants) * 100 : 0
    }));

    this.currencyDonutOptions = this.donutOption(
      entries.map(e => ({ name: e.name, value: e.count, itemStyle: { color: e.color } })),
      `${entries.length}`,
      entries.length === 1 ? 'currency' : 'currencies',
      (v: any) => `${Number(v).toLocaleString('en-IN')} merchants`
    );
  }

  private getSuccessGaugeColor(rate: number): string {
    if (rate >= 90) return '#3CB371';
    if (rate >= 75) return this.BRAND_BLUE;
    return '#E22727';
  }

  private buildSuccessGauge(rate: number): EChartsOption {
    const color = this.getSuccessGaugeColor(rate);
    return {
      series: [{
        type: 'gauge' as const,
        startAngle: 210,
        endAngle: -30,
        min: 0,
        max: 100,
        radius: '92%',
        center: ['50%', '58%'],
        progress: { show: true, width: 14, roundCap: true, itemStyle: { color } },
        axisLine: { lineStyle: { width: 14, color: [[1, '#EAF1FB']] } },
        pointer: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        anchor: { show: false },
        title: { show: false },
        detail: {
          valueAnimation: true,
          fontSize: 26,
          fontWeight: 700,
          fontFamily: 'Arial',
          color: '#0D1B2A',
          offsetCenter: [0, 0],
          formatter: '{value}%'
        },
        data: [{ value: Number(rate.toFixed(2)) }]
      }],
      animationDuration: 700
    } as EChartsOption;
  }

  get merchantLeaderboard(): any[] {
    const all = (this.merchantCollection || []).slice()
      .sort((a: any, b: any) => (b.amount || 0) - (a.amount || 0));
    const grandTotal = all.reduce((s: number, m: any) => s + (m.amount || 0), 0);
    const list = all.slice(0, 8);
    const max = list.length ? Math.max(...list.map((m: any) => m.amount || 0)) : 0;
    return list.map((m: any, i: number) => ({
      ...m,
      rank: i + 1,
      share: max ? ((m.amount || 0) / max) * 100 : 0,
      pct: grandTotal ? ((m.amount || 0) / grandTotal) * 100 : 0,
      currency: m.merchant_data?.basecurrency || this.currencySymbol || ''
    }));
  }

  get merchantCount(): number {
    return (this.merchantCollection || []).length;
  }

  toTitleCase(str: string): string {
    if (!str) return '';
    return str.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  }

  private hexToRgba(hex: string, alpha: number): string {
    const h = hex.replace('#', '');
    const r = parseInt(h.substring(0, 2), 16);
    const g = parseInt(h.substring(2, 4), 16);
    const b = parseInt(h.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  private compactNumber(v: number): string {
    if (Math.abs(v) >= 1e7) return (v / 1e7).toFixed(1) + 'Cr';
    if (Math.abs(v) >= 1e5) return (v / 1e5).toFixed(1) + 'L';
    if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + 'k';
    return `${v}`;
  }

  private buildAreaOption(times: string[], data: any[], color: string): EChartsOption {
    const numeric = data.map(d => Number(d) || 0);
    const symbol = this.currencySymbol || '';

    return {
      grid: { left: 12, right: 24, top: 28, bottom: 8, containLabel: true },
      tooltip: {
        trigger: 'axis' as const,
        backgroundColor: '#0D1B2A',
        borderWidth: 0,
        textStyle: { color: '#fff', fontFamily: 'Arial', fontSize: 12 },
        axisPointer: { type: 'line' as const, lineStyle: { color: this.BRAND_BLUE, width: 1, type: 'dashed' as const } },
        valueFormatter: (value: any) => `${symbol} ${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
      },
      xAxis: {
        type: 'category' as const,
        data: times,
        boundaryGap: false,
        axisLine: { lineStyle: { color: '#E3E3E3' } },
        axisTick: { show: false },
        axisLabel: { color: '#505050', fontSize: 11 }
      },
      yAxis: {
        type: 'value' as const,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: '#505050', fontSize: 11, formatter: (v: number) => this.compactNumber(v) },
        splitLine: { lineStyle: { color: '#EAF1FB' } }
      },
      dataZoom: [{ type: 'inside' as const, zoomOnMouseWheel: true, moveOnMouseMove: true }],
      series: [{
        data: numeric,
        type: 'line' as const,
        smooth: true,
        smoothMonotone: 'x' as const,
        showSymbol: false,
        sampling: 'lttb' as const,
        lineStyle: { width: 3, color },
        itemStyle: { color },
        areaStyle: {
          color: {
            type: 'linear' as const,
            x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: this.hexToRgba(color, 0.28) },
              { offset: 1, color: this.hexToRgba(color, 0.02) }
            ]
          }
        },
        markLine: {
          silent: true,
          symbol: 'none',
          label: { formatter: 'avg', color: '#505050', fontSize: 10 },
          lineStyle: { color: this.hexToRgba(color, 0.35), type: 'dashed' as const, width: 1 },
          data: [{ type: 'average', name: 'Average' }]
        }
      }],
      animationDuration: 600,
      animationEasing: 'cubicOut' as const
    } as EChartsOption;
  }

  private buildRangeChart(data: Array<{ _id: string; amount: number }>): void {
    const sorted = (data || []).slice().sort((a, b) => a._id.localeCompare(b._id));
    const times = sorted.map(d => {
      const [datePart, hour] = d._id.split(' ');
      return moment(`${datePart} ${hour}:00`, 'MM-DD HH:mm').format('DD MMM, ha');
    });
    const series = sorted.map(d => Number(((d.amount || 0) / 100).toFixed(2)));
    this.rangeChartOptions = this.buildAreaOption(times, series, this.BRAND_BLUE);
  }

  getArrowClass(left: number, right: number) {
    if (left >= right) return 'badge bg-success rounded-pill';
    return 'badge bg-danger rounded-pill';
  }

  getArrowIcon(left: number, right: number) {
    if (left >= right) return 'fas fa-angle-double-up';
    return 'fas fa-angle-double-down';
  }

  // ----- Transaction lookup -----

  onSearch(value: string): void {
    const trimmed = value?.trim();
    if (!trimmed) return;
    this.selectedTransactionId = trimmed;
    this.showDetailsModal = true;
  }

  onCloseDetails(): void {
    this.showDetailsModal = false;
  }

  // ----- Filter bar / custom date range -----

  onDashboardFilterChange(event: { filterIndex: number; value: string }): void {
    if (event?.value === 'custom') {
      this.openCustomDatePickerModal = true;
    } else {
      this.filterCustomeDate.start_date = this.getTodayDateString();
      this.filterCustomeDate.end_date = this.getTodayDateString();
      this.openCustomDatePickerModal = false;
      this.applyDashboardFilter(event.value);
    }
  }

  applyCustomDateFilter(): void {
    const queryString = this.buildDateRangeQuery(this.filterCustomeDate.start_date, this.filterCustomeDate.end_date);
    this.loadDashboardData(queryString);
    this.openCustomDatePickerModal = false;
  }

  onCloseCustomDatePickerModal(): void {
    this.openCustomDatePickerModal = false;
  }

  private normalizeDateInput(value: any): string | null {
    if (moment.isMoment(value)) return value.format('YYYY-MM-DD');
    if (value instanceof Date) return this.datePipe.transform(value, 'yyyy-MM-dd') ?? value.toISOString().split('T')[0];
    if (typeof value === 'string') return value;
    return this.parseDateValue(value);
  }

  private ensureFromDate(dateValue: string): string {
    if (this.filterCustomeDate.end_date && new Date(dateValue) > new Date(this.filterCustomeDate.end_date)) {
      return this.filterCustomeDate.end_date;
    }
    return dateValue;
  }

  private ensureToDate(dateValue: string): string {
    if (this.filterCustomeDate.start_date && new Date(dateValue) < new Date(this.filterCustomeDate.start_date)) {
      return this.filterCustomeDate.start_date;
    }
    return dateValue;
  }

  private updateFromDate(dateValue: string): void {
    this.minDateEndToday = this.parseDateValue(new Date(dateValue));
    this.maxDateFromToday = this.filterCustomeDate.end_date
      ? this.parseDateValue(new Date(this.filterCustomeDate.end_date))
      : this.parseDateValue(new Date(dateValue));
    this.filterCustomeDate.start_date = this.ensureFromDate(dateValue);
  }

  private updateToDate(dateValue: string): void {
    this.maxDateFromToday = this.filterCustomeDate.end_date
      ? this.parseDateValue(new Date(this.filterCustomeDate.end_date))
      : this.parseDateValue(new Date(dateValue));
    this.filterCustomeDate.end_date = this.ensureToDate(dateValue);
  }

  onDateChange(value: any, type: 'fromDate' | 'toDate'): void {
    const dateValue = this.normalizeDateInput(value);
    if (!dateValue) return;
    if (type === 'fromDate') {
      this.updateFromDate(dateValue);
    } else {
      this.updateToDate(dateValue);
    }
  }

  private parseDateValue(value: any): string | null {
    if (value instanceof Date) {
      return this.datePipe.transform(value, 'yyyy-MM-dd') ?? value.toISOString().split('T')[0];
    }
    if (typeof value === 'string') {
      return value;
    }
    return null;
  }

  private getTodayDateString(): string {
    return new Date().toISOString().split('T')[0];
  }

  private buildDateRangeQuery(startDate: string, endDate: string): string {
    const start = moment(new Date(startDate)).tz(this.timezone).startOf('day').format('YYYY-MM-DD');
    const end = moment(new Date(endDate)).tz(this.timezone).endOf('day').format('YYYY-MM-DD');
    return `fromDate=${start}&toDate=${end}`;
  }

  private applyDashboardFilter(value: string): void {
    const filterMap: Record<string, { range: [moment.unitOfTime.StartOf, moment.unitOfTime.StartOf]; label: string }> = {
      today: { range: ['day', 'day'], label: 'Today' },
      yesterday: { range: ['day', 'day'], label: 'Yesterday' },
      week: { range: ['isoWeek', 'isoWeek'], label: 'This Week' },
      month: { range: ['month', 'month'], label: 'This Month' }
    };

    const filter = filterMap[value];
    if (!filter) return;

    const queryString = value === 'yesterday'
      ? this.buildYesterdayQuery()
      : this.buildQueryForRange(filter.range[0], filter.range[1]);

    this.today = filter.label;
    this.loadDashboardData(queryString);
  }

  private buildQueryForRange(startUnit: moment.unitOfTime.StartOf, endUnit: moment.unitOfTime.StartOf): string {
    const start = moment().tz(this.timezone).startOf(startUnit).format('YYYY-MM-DD');
    const end = moment().tz(this.timezone).endOf(endUnit).format('YYYY-MM-DD');
    return `fromDate=${start}&toDate=${end}`;
  }

  private buildYesterdayQuery(): string {
    const start = moment().tz(this.timezone).subtract(1, 'day').startOf('day').format('YYYY-MM-DD');
    const end = moment().tz(this.timezone).subtract(1, 'day').endOf('day').format('YYYY-MM-DD');
    return `fromDate=${start}&toDate=${end}`;
  }
}
