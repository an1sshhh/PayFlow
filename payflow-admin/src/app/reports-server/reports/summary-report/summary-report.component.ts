import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import type { EChartsOption } from 'echarts';

import {
  PfChartCardComponent, PfFilterPillComponent, PfMetricTile, PfMetricTilesComponent, PfTableComponent, TableColumn, TableRow,
} from '../../../ui/data';
import { PfDatePickerComponent } from '../../../ui/forms';
import { PfIconComponent } from '../../../ui/icon/icon.component';
import { PfButtonComponent, PfEmptyStateComponent, PfSectionComponent, PfSpinnerComponent, PfToastComponent } from '../../../ui/layout';
import { ShareBar, ShareBarsComponent } from '../../components/share-bars/share-bars.component';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

type QuickPeriod = 'today' | 'yesterday' | 'weekly' | 'monthly' | 'custom';

@Component({
  selector: 'app-summary-report',
  standalone: true,
  imports: [
    FormsModule,
    PfButtonComponent,
    PfChartCardComponent,
    PfDatePickerComponent,
    PfEmptyStateComponent,
    PfFilterPillComponent,
    PfIconComponent,
    PfMetricTilesComponent,
    PfSectionComponent,
    PfSpinnerComponent,
    PfTableComponent,
    PfToastComponent,
    ShareBarsComponent,
  ],
  templateUrl: './summary-report.component.html',
  styleUrls: ['./summary-report.component.scss'],
  providers: [DatePipe]
})
export class SummaryReportComponent implements OnInit, OnDestroy {
  private readonly api    = inject(ApiService);
  private readonly cdr    = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly destroy$ = new Subject<void>();

  API_URL = environment.apiUrl;

  // ── Period filter ──────────────────────────────────────────────────────────
  activePeriod: QuickPeriod = 'today';
  fromDate = '';
  toDate   = '';
  maxDate  = new Date();
  dateError = '';

  readonly periods: { key: QuickPeriod; label: string }[] = [
    { key: 'today',     label: 'Today'     },
    { key: 'yesterday', label: 'Yesterday' },
    { key: 'weekly',    label: 'Weekly'    },
    { key: 'monthly',   label: 'Monthly'   },
    { key: 'custom',    label: 'Custom'    }
  ];

  // State
  isLoading  = false;
  isExporting = false;
  hasFetched = false;
  currentFilters: any = {};

  // Data
  kpi:                any[] = [];
  statusSummary:      any[] = [];
  collectionsOverTime: any[] = [];
  allDates:           string[] = [];
  terminalSummary:    any[] = [];
  cardBinSummary:     any[] = [];
  failureReasons:     any[] = [];
  funnel:             any[] = [];
  distributions: {
    statusDist:      any[];
    acquirerDist:    any[];
    currencyDist:    any[];
    paymentTypeDist: any[];
  } = { statusDist: [], acquirerDist: [], currencyDist: [], paymentTypeDist: [] };

  // Charts
  statusDonutOptions:      EChartsOption = {};
  acquirerDonutOptions:    EChartsOption = {};
  currencyDonutOptions:    EChartsOption = {};
  paymentTypeDonutOptions: EChartsOption = {};
  collectionsLineOptions:  EChartsOption = {};

  // Toast
  showToast   = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  // What the template draws, built once per response
  tiles: PfMetricTile[] = [];
  funnelBars: ShareBar[] = [];
  failureBars: ShareBar[] = [];
  kpiRows: TableRow[] = [];
  terminalRows: TableRow[] = [];
  binRows: TableRow[] = [];

  readonly kpiColumns: TableColumn[] = [
    { key: 'currency', label: 'Currency' },
    { key: 'total', label: 'Total', type: 'number', card: 'summary' },
    { key: 'captured', label: 'Captured', type: 'number', card: 'detail' },
    { key: 'failed', label: 'Failed', type: 'number', descp_key: 'failedAmount', descp_type: 'number', card: 'detail' },
    { key: 'dropped', label: 'Dropped', type: 'number', descp_key: 'droppedAmount', descp_type: 'number', card: 'detail' },
    { key: 'refund', label: 'Refund', type: 'number', descp_key: 'refundAmount', descp_type: 'number', card: 'detail' },
    { key: 'successRate', label: 'Success rate', type: 'number', card: 'summary' },
    { key: 'totalAmount', label: 'Total amount', type: 'number', card: 'detail' },
    { key: 'capturedAmount', label: 'Captured amount', type: 'number' },
  ];
  readonly terminalColumns: TableColumn[] = [
    { key: 'terminalName', label: 'Terminal name', card: 'title' },
    { key: 'terminal', label: 'Terminal (API key)', card: 'detail' },
    { key: 'total', label: 'Total', type: 'number', card: 'summary' },
    { key: 'captured', label: 'Captured', type: 'number', card: 'detail' },
    { key: 'successRate', label: 'Success rate', type: 'number', card: 'summary' },
    { key: 'totalAmount', label: 'Total amount', type: 'number', card: 'detail' },
    { key: 'capturedAmount', label: 'Captured amount', type: 'number' },
  ];
  readonly binColumns: TableColumn[] = [
    { key: 'bin', label: 'BIN' },
    { key: 'cardType', label: 'Card type' },
    { key: 'count', label: 'Count', type: 'number', card: 'summary' },
    { key: 'amount', label: 'Amount', type: 'number' },
  ];

  ngOnInit(): void {
    this.selectPeriod('today');   // default to Today and auto-fetch

    // Listen for extra filter changes (merchant, currency, acquirer, status) dispatched by parent view
    window.addEventListener('applyReportFilters', this.handleParentFilters);
    window.addEventListener('resetReportFilters', this.handleReset);
    window.addEventListener('downloadSearchCSV',  this.handleCsvDownload);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.handleParentFilters);
    window.removeEventListener('resetReportFilters', this.handleReset);
    window.removeEventListener('downloadSearchCSV',  this.handleCsvDownload);
  }

  // Parent view dispatches this when user clicks Fetch Report with merchant/currency/status selected
  private handleParentFilters = (e: any): void => {
    const d = e.detail || {};
    if (d.reportType && d.reportType !== 'summary') return;
    // Keep our period-based dates; pick up merchant, currency, acquirer, status from parent
    this.currentFilters = {
      from_date:     this.fromDate || d.from_date,
      to_date:       this.toDate   || d.to_date,
      merchant_id:   d.merchant_id    || '',
      curr_code:     d.curr_code      || '',
      acquirer_id:   d.acquirer_id    || '',
      acquirer_name: d.acquirer_name  || '',
      status:        d.status         || ''
    };
    this.fetchReport();
  };

  private handleReset = (e: any): void => {
    const d = e?.detail || {};
    if (d.reportType && d.reportType !== 'summary') return;
    this.selectPeriod('today');
  };

  private handleCsvDownload = (e: any): void => {
    const d = e?.detail || {};
    if (d.reportType && d.reportType !== 'summary') return;
    this.exportCsv();
  };

  // ── Period selection ────────────────────────────────────────────────────

  selectPeriod(period: QuickPeriod): void {
    this.activePeriod = period;
    this.dateError    = '';

    const today    = new Date();
    // Use local timezone for date formatting (toISOString converts to UTC,
    // which shifts dates backward in positive-offset timezones like Asia/Calcutta)
    const fmtDate  = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    switch (period) {
      case 'today':
        this.fromDate = fmtDate(today);
        this.toDate   = fmtDate(today);
        this.applyFilter();
        break;
      case 'yesterday': {
        const yd = new Date(today); yd.setDate(today.getDate() - 1);
        this.fromDate = fmtDate(yd);
        this.toDate   = fmtDate(yd);
        this.applyFilter();
        break;
      }
      case 'weekly': {
        const day = today.getDay();                        // 0=Sun … 6=Sat
        const sun = new Date(today);
        sun.setDate(today.getDate() - day);                // back to Sunday
        const sat = new Date(today);
        sat.setDate(today.getDate() + (6 - day));          // forward to Saturday
        this.fromDate = fmtDate(sun);
        this.toDate   = fmtDate(sat);
        this.applyFilter();
        break;
      }
      case 'monthly': {
        const first = new Date(today.getFullYear(), today.getMonth(), 1);
        this.fromDate = fmtDate(first);
        this.toDate   = fmtDate(today);
        this.applyFilter();
        break;
      }
      case 'custom':
        // Don't auto-fetch — wait for user to pick dates and click Search
        break;
    }
    this.cdr.detectChanges();
  }

  onFromDateChange(val: any): void {
    this.fromDate  = this.normDate(val);
    this.dateError = '';
  }

  onToDateChange(val: any): void {
    this.toDate    = this.normDate(val);
    this.dateError = '';
  }

  private normDate(val: any): string {
    if (!val) return '';
    if (typeof val === 'string' && val.match(/^\d{4}-\d{2}-\d{2}/)) return val.slice(0, 10);
    const d = new Date(val);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }

  /** The pill's own words: the period, then the days it covers. */
  get periodText(): string {
    const label = this.periods.find(p => p.key === this.activePeriod)?.label ?? '';
    const day = (d: string): string => this.datePipe.transform(d, 'dd MMM yyyy') ?? '';
    const days = this.fromDate === this.toDate ? day(this.fromDate) : [this.fromDate, this.toDate].filter(Boolean).map(day).join(' – ');
    return days ? `${label}, ${days}` : label;
  }

  /** Closes the pill once the dates are accepted. */
  searchDates(pill: PfFilterPillComponent): void {
    this.applyFilter();
    if (!this.dateError) pill.close();
  }

  applyFilter(): void {
    if (this.activePeriod === 'custom') {
      if (!this.fromDate || !this.toDate) {
        this.dateError = 'Please select both From Date and To Date.';
        return;
      }
      if (this.fromDate > this.toDate) {
        this.dateError = 'From Date cannot be later than To Date.';
        return;
      }
    }
    this.dateError = '';
    this.currentFilters = {
      ...this.currentFilters,           // preserve merchant/currency/status from parent
      from_date: this.fromDate,
      to_date:   this.toDate
    };
    this.fetchReport();
  }

  fetchReport(): void {
    if (this.isLoading) return;
    this.isLoading = true;
    this.hasFetched = false;
    this.cdr.detectChanges();

    const filters: any = {};
    ['from_date', 'to_date', 'merchant_id', 'curr_code', 'acquirer_id', 'acquirer_name', 'status', 'terminal_id'].forEach(k => {
      if (this.currentFilters[k]) filters[k] = this.currentFilters[k];
    });

    this.api.post(`${this.API_URL}/reports/view/summary/data`, { filters })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          const d = res?.data || res || {};
          this.kpi                = d.kpi                || [];
          this.statusSummary      = d.statusSummary      || [];
          this.collectionsOverTime= d.collectionsOverTime|| [];
          this.allDates           = d.allDates           || [];
          this.distributions      = d.distributions      || { statusDist: [], acquirerDist: [], currencyDist: [], paymentTypeDist: [] };
          this.terminalSummary    = d.terminalSummary    || [];
          this.cardBinSummary     = d.cardBinSummary     || [];
          this.failureReasons     = d.failureReasons     || [];
          this.funnel             = d.funnel             || [];

          this.buildCharts();
          this.isLoading  = false;
          this.hasFetched = true;
          this.cdr.detectChanges();
        },
        error: () => {
          this.isLoading  = false;
          this.hasFetched = true;
          this.toast('Failed to fetch summary report. Please try again.', 'error');
          this.cdr.detectChanges();
        }
      });
  }

  exportCsv(): void {
    const params = new URLSearchParams();
    ['from_date', 'to_date', 'merchant_id', 'status', 'terminal_id', 'curr_code', 'acquirer_name'].forEach(k => {
      if (this.currentFilters[k]) params.set(k, this.currentFilters[k]);
    });
    window.open(`${this.API_URL}/reports/view/summary/download/csv?${params.toString()}`, '_blank');
  }

  exportPdf(): void {
    if (this.isExporting) return;
    this.isExporting = true;
    this.toast('Generating PDF, download will start shortly…', 'info');

    const filters = {};
    ['from_date', 'to_date', 'merchant_id', 'status', 'terminal_id'].forEach(k => {
      if (this.currentFilters[k]) (filters as any)[k] = this.currentFilters[k];
    });

    const params = new URLSearchParams({ reportType: 'summary', filters: JSON.stringify(filters) });
    const url = `${this.API_URL}/reports/view/export/pdf?${params.toString()}`;

    const timer = setTimeout(() => {
      this.isExporting = false;
      this.toast('PDF generation timed out. Please try again.', 'error');
      this.cdr.detectChanges();
    }, 30000);

    fetch(url, { credentials: 'include' })
      .then(r => {
        clearTimeout(timer);
        if (!r.ok) throw new Error(`Server error: ${r.status}`);
        return r.blob();
      })
      .then(blob => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `Summary_Report_${this.currentFilters['from_date'] || 'today'}_to_${this.currentFilters['to_date'] || 'today'}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
        this.isExporting = false;
        this.cdr.detectChanges();
      })
      .catch(() => {
        clearTimeout(timer);
        this.isExporting = false;
        this.toast('Failed to generate PDF. Please try again.', 'error');
        this.cdr.detectChanges();
      });
  }

  // ── Computed helpers ─────────────────────────────────────────────────────

  get totalTxns():      number { return this.kpi.reduce((s, k) => s + (k.totalTxns || 0), 0); }
  get capturedTxns():   number { return this.kpi.reduce((s, k) => s + (k.capturedTxns || 0), 0); }
  get overallSuccessRate(): number {
    return this.totalTxns > 0 ? Math.round((this.capturedTxns / this.totalTxns) * 10000) / 100 : 0;
  }

  get totalFailures():  number {
    return this.failureReasons.reduce((s, f) => s + f.count, 0);
  }

  /** Conversion rate from previous stage */
  funnelConversion(index: number): string {
    if (index === 0 || !this.funnel[index - 1]?.count) return '—';
    const prev = this.funnel[index - 1].count;
    const curr = this.funnel[index].count;
    const rate = prev > 0 ? Math.round((curr / prev) * 10000) / 100 : 0;
    return `${rate}%`;
  }

  fmt(n: number):     string { return (n ?? 0).toLocaleString('en-US'); }
  fmtAmt(a: number):  string { return (a ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  fmtPct(p: number):  string { return (p ?? 0).toFixed(2) + '%'; }

  private clearData(): void {
    this.hasFetched         = false;
    this.kpi                = [];
    this.statusSummary      = [];
    this.collectionsOverTime= [];
    this.allDates           = [];
    this.distributions      = { statusDist: [], acquirerDist: [], currencyDist: [], paymentTypeDist: [] };
    this.terminalSummary    = [];
    this.cardBinSummary     = [];
    this.failureReasons     = [];
    this.funnel             = [];
    this.cdr.detectChanges();
  }

  // ── Chart builders ───────────────────────────────────────────────────────

  private buildCharts(): void {
    this.buildDonut('statusDonutOptions',      this.distributions.statusDist,      'Transaction Status');
    this.buildDonut('acquirerDonutOptions',    this.distributions.acquirerDist,    'Acquirer Split');
    this.buildDonut('currencyDonutOptions',    this.distributions.currencyDist,    'Currency Split');
    this.buildDonut('paymentTypeDonutOptions', this.distributions.paymentTypeDist, 'Payment Type');
    this.buildCollectionsLine();
    this.buildFigures();
  }

  private buildFigures(): void {
    this.tiles = [
      { id: 'total', label: 'Total transactions', value: this.fmt(this.totalTxns) },
      { id: 'captured', label: 'Captured transactions', value: this.fmt(this.capturedTxns) },
      { id: 'rate', label: 'Success rate', value: this.fmtPct(this.overallSuccessRate) },
    ];
    const widest = this.funnel[0]?.count || 1;
    this.funnelBars = this.funnel.map((stage, i) => ({
      label: stage.stage,
      value: this.fmt(stage.count),
      share: Math.min(100, (stage.count / widest) * 100),
      note: i > 0 ? `${this.funnelConversion(i)} conversion` : 'Start',
    }));
    this.failureBars = this.failureReasons.map(f => ({
      label: f.reason,
      value: this.fmt(f.count),
      share: this.totalFailures > 0 ? (f.count / this.totalFailures) * 100 : 0,
    }));
    this.kpiRows = this.kpi.map((k, i) => ({
      id: i, currency: k.currency, total: this.fmt(k.totalTxns), captured: this.fmt(k.capturedTxns),
      failed: this.fmt(k.failedTxns), failedAmount: this.fmtAmt(k.failedAmount),
      dropped: this.fmt(k.droppedTxns), droppedAmount: this.fmtAmt(k.droppedAmount),
      refund: this.fmt(k.refundTxns), refundAmount: this.fmtAmt(k.refundAmount),
      successRate: this.fmtPct(k.successRate), totalAmount: this.fmtAmt(k.totalAmount), capturedAmount: this.fmtAmt(k.capturedAmount),
    }));
    this.terminalRows = this.terminalSummary.map((t, i) => ({
      id: i, terminal: t.terminal, terminalName: t.terminalName, total: this.fmt(t.total), captured: this.fmt(t.captured),
      successRate: this.fmtPct(t.successRate), totalAmount: this.fmtAmt(t.totalAmount), capturedAmount: this.fmtAmt(t.capturedAmount),
    }));
    this.binRows = this.cardBinSummary.map((c, i) => ({
      id: i, bin: c.bin, cardType: c.cardType, count: this.fmt(c.count), amount: this.fmtAmt(c.amount),
    }));
  }

  private buildDonut(prop: keyof this, data: any[], seriesName: string): void {
    const chartData = data.map(d => ({
      name:  d.name,
      value: d.count,
      pct:   d.percent
    }));
    (this as any)[prop] = {
      tooltip: {
        trigger: 'item',
        formatter: (p: any) => `${p.name}<br/>Count: ${this.fmt(p.data.value)} (${p.data.pct}%)`
      },
      legend: {
        type: 'scroll',
        orient: 'horizontal',
        bottom: 0,
        left: 'center'
      },
      series: [{
        name: seriesName,
        type: 'pie',
        radius: ['42%', '68%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        label: { show: false },
        labelLine: { show: false },
        emphasis: {
          label: { show: true, fontSize: 12, fontWeight: 'bold' }
        },
        data: chartData
      }]
    } as EChartsOption;
  }

  private buildCollectionsLine(): void {
    if (!this.collectionsOverTime.length || !this.allDates.length) {
      this.collectionsLineOptions = {};
      return;
    }
    const series = this.collectionsOverTime.map(s => ({
      name: s.currency,
      type: 'line' as const,
      data: this.allDates.map(d => {
        const point = s.series.find((p: any) => p.date === d);
        return point ? point.amount : 0;
      })
    }));

    this.collectionsLineOptions = {
      tooltip: { trigger: 'axis', valueFormatter: (v: any) => this.fmtAmt(v) },
      legend: { data: this.collectionsOverTime.map(s => s.currency), top: 0 },
      xAxis: { type: 'category', data: this.allDates },
      yAxis: { type: 'value', axisLabel: { formatter: (v: any) => this.fmtAmt(v) } },
      series
    } as EChartsOption;
  }

  private toast(msg: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = msg;
    this.toastType    = type;
    this.showToast    = true;
    setTimeout(() => { this.showToast = false; this.cdr.detectChanges(); }, 4000);
  }
}
