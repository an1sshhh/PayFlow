import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, forkJoin, of } from 'rxjs';
import { catchError, takeUntil } from 'rxjs/operators';
import type { EChartsOption } from 'echarts';

// VMS Components
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsChartCardComponent } from '../../../shared/components/data-components/vms-charts/vms-chart-card.component';
import { VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';

// Services
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

// Generic Filter Board
import { GenericFilterBoardComponent, FilterConfig } from '../../components/generic-filter-board/generic-filter-board.component';

export interface StatusMetric {
  status: string;
  statusName: string;
  totalTransactionCount: number;
  totalTransactionAmount: number;
}

export interface FailureReasonMetric {
  failureReason: string;
  totalTransactionCount: number;
  totalTransactionAmount: number;
}

export interface StageMetric {
  status: string;
  statusName: string;
  totalTransactionCount: number;
  totalTransactionAmount: number;
}

export interface FunnelSummary {
  totalTransactions: number;
  totalTransactionAmount: number;
  settledTransactionCount: number;
  settledTransactionAmount: number;
}

@Component({
  selector: 'app-funnel-report',
  standalone: true,
  imports: [
    FormsModule,
    VmsChartCardComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    GenericFilterBoardComponent
],
  templateUrl: './funnel-report.component.html',
  styleUrls: ['./funnel-report.component.scss'],
  providers: [DatePipe]
})
export class FunnelReportComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly destroy$ = new Subject<void>();

  API_URL = environment.apiUrl;

  // Current filter values
  currentFilters: any = {};

  // Data
  statusMetrics: StatusMetric[] = [];
  failureReasonMetrics: FailureReasonMetric[] = [];
  stageMetrics: StageMetric[] = [];
  summary: FunnelSummary = {
    totalTransactions: 0,
    totalTransactionAmount: 0,
    settledTransactionCount: 0,
    settledTransactionAmount: 0
  };

  statusPieOptions: EChartsOption = {};
  failureReasonPieOptions: EChartsOption = {};
  stageWisePieOptions: EChartsOption = {};

  // State
  isLoading = false;
  hasFetched = false;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  ngOnInit(): void {
    this.loadDropdowns();

    // Use bound arrow methods so removeEventListener works correctly
    window.addEventListener('applyReportFilters', this.handleApplyFilters);
    window.addEventListener('resetReportFilters', this.handleResetFilters);

    // Check if we have stored filters from parent
    const storedFilters = localStorage.getItem('reportFilters');
    if (storedFilters) {
      try {
        const parsed = JSON.parse(storedFilters);
        // Only auto-fetch if the stored filters are for funnel
        if (!parsed.reportType || parsed.reportType === 'funnel') {
          this.currentFilters = parsed;
          this.fetchReport();
        }
      } catch (_) {}
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.handleApplyFilters);
    window.removeEventListener('resetReportFilters', this.handleResetFilters);
  }

  private handleApplyFilters = (event: any): void => {
    const detail = event.detail || {};
    // Only respond if the event targets this report type (or has no reportType — legacy)
    if (detail.reportType && detail.reportType !== 'funnel') return;
    this.currentFilters = detail;
    this.fetchReport();
  };

  private handleResetFilters = (event: any): void => {
    const detail = event?.detail || {};
    if (detail.reportType && detail.reportType !== 'funnel') return;
    this.currentFilters = {};
    this.hasFetched = false;
    this.statusMetrics = [];
    this.failureReasonMetrics = [];
    this.stageMetrics = [];
    this.cdr.detectChanges();
  }

  private loadDropdowns(): void {
    // Dropdowns are now managed by parent component
  }

  onFilterApplied(filters: any): void {
    this.currentFilters = { ...filters };
    this.fetchReport();
  }

  onFilterReset(): void {
    this.currentFilters = {};
    this.fetchReport();
  }

  onExport(format: 'pdf' | 'csv' | 'excel'): void {
    if (format === 'pdf') {
      this.exportPdf();
    } else if (format === 'csv') {
      this.exportCsv();
    }
  }

  fetchReport(): void {
    if (this.isLoading) return;

    // Build query params
    const params: Record<string, string> = {};
    Object.keys(this.currentFilters).forEach(key => {
      if (this.currentFilters[key]) {
        params[key] = this.currentFilters[key];
      }
    });

    const queryString = new URLSearchParams(params).toString();

    this.isLoading = true;
    this.hasFetched = false;
    this.cdr.detectChanges();

    forkJoin([
      this.apiService.get(`${this.API_URL}/base/funnel-report?${queryString}`).pipe(catchError(() => of(null))),
      this.apiService.get(`${this.API_URL}/base/funnel-failure-metrics?${queryString}`).pipe(catchError(() => of(null))),
      this.apiService.get(`${this.API_URL}/base/funnel-stage-report?${queryString}`).pipe(catchError(() => of(null)))
    ])
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: ([statusRes, failureRes, stageRes]: any[]) => {
          const statusData = statusRes?.data?.data ?? statusRes?.data ?? statusRes ?? {};
          const failureData = failureRes?.data?.data ?? failureRes?.data ?? failureRes ?? {};
          const stageData = stageRes?.data?.data ?? stageRes?.data ?? stageRes ?? {};

          this.statusMetrics = statusData?.statusMetrics || [];
          this.summary = statusData?.summary || this.summary;
          this.failureReasonMetrics = failureData?.failureReasonMetrics || [];
          this.stageMetrics = stageData?.stageMetrics || [];

          if (!this.stageMetrics.length && this.statusMetrics.length) {
            this.stageMetrics = this.buildFallbackStageMetricsFromStatus();
          }

          this.buildStatusPieOptions();
          this.buildFailureReasonPieOptions();
          this.buildStageWisePieOptions();
          this.isLoading = false;
          this.hasFetched = true;
          this.cdr.detectChanges();
        },
        error: (_err: any) => {
          this.isLoading = false;
          this.hasFetched = true;
          this.showToastMsg('Failed to fetch funnel report. Please try again.', 'error');
          this.cdr.detectChanges();
        }
      });
  }

  exportCsv(): void {
    const queryString = new URLSearchParams(this.currentFilters as any).toString();
    const url = `${this.API_URL}/base/funnel-report/export?${queryString}`;
    window.open(url, '_blank');
  }

  exportPdf(): void {
    const url = `${this.API_URL}/base/funnel-report/export-pdf?${new URLSearchParams(this.currentFilters as any).toString()}`;

    this.showToastMsg('Generating PDF, download will start shortly…', 'info');

    fetch(url, { credentials: 'include' })
      .then(r => {
        if (!r.ok) throw new Error(`Server error: ${r.status}`);
        return r.blob();
      })
      .then(blob => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `Funnel_Report_${this.currentFilters['from_date']}_to_${this.currentFilters['to_date']}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
      })
      .catch(() => this.showToastMsg('Failed to generate PDF. Please try again.', 'error'));
  }

  formatNumber(n: number): string {
    return (n ?? 0).toLocaleString('en-US');
  }

  formatAmount(amount: number): string {
    return (amount ?? 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  private buildStatusPieOptions(): void {
    const chartData = this.statusMetrics.map((item) => ({
      name: item.statusName,
      value: item.totalTransactionCount,
      amount: item.totalTransactionAmount
    }));

    this.statusPieOptions = {
      tooltip: {
        trigger: 'item',
        formatter: (params: any) => {
          const count = Number(params.data?.value || 0);
          const amount = Number(params.data?.amount || 0);
          return `${params.name}<br/>Total Txn Count: ${this.formatNumber(count)}<br/>Total Txn Amount: ${this.formatAmount(amount)}`;
        }
      },
      legend: {
        orient: 'vertical',
        left: 'left',
        top: 'middle'
      },
      series: [
        {
          name: 'Status Distribution',
          type: 'pie',
          radius: ['35%', '68%'],
          center: ['60%', '52%'],
          avoidLabelOverlap: true,
          label: {
            formatter: '{b}: {c}'
          },
          data: chartData
        }
      ]
    };
  }

  private buildFailureReasonPieOptions(): void {
    const chartData = this.failureReasonMetrics.map((item) => ({
      name: item.failureReason,
      value: item.totalTransactionCount,
      amount: item.totalTransactionAmount
    }));

    this.failureReasonPieOptions = {
      tooltip: {
        trigger: 'item',
        formatter: (params: any) => {
          const count = Number(params.data?.value || 0);
          const amount = Number(params.data?.amount || 0);
          return `${params.name}<br/>Failed Txn Count: ${this.formatNumber(count)}<br/>Failed Txn Amount: ${this.formatAmount(amount)}`;
        }
      },
      legend: {
        orient: 'vertical',
        left: 'left',
        top: 'middle'
      },
      series: [
        {
          name: 'Failure Reason Distribution',
          type: 'pie',
          radius: ['35%', '68%'],
          center: ['60%', '52%'],
          avoidLabelOverlap: true,
          label: {
            formatter: '{b}: {c}'
          },
          data: chartData
        }
      ]
    };
  }

  private buildStageWisePieOptions(): void {
    const chartData = this.stageMetrics.map((item) => ({
      name: item.statusName,
      value: item.totalTransactionCount,
      amount: item.totalTransactionAmount
    }));

    this.stageWisePieOptions = {
      tooltip: {
        trigger: 'item',
        formatter: (params: any) => {
          const count = Number(params.data?.value || 0);
          const amount = Number(params.data?.amount || 0);
          return `${params.name}<br/>Stage Txn Count: ${this.formatNumber(count)}<br/>Stage Txn Amount: ${this.formatAmount(amount)}`;
        }
      },
      legend: {
        orient: 'vertical',
        left: 'left',
        top: 'middle'
      },
      series: [
        {
          name: 'Stage Wise Distribution',
          type: 'pie',
          radius: ['35%', '68%'],
          center: ['60%', '52%'],
          avoidLabelOverlap: true,
          label: {
            formatter: '{b}: {c}'
          },
          data: chartData
        }
      ]
    };
  }

  private buildFallbackStageMetricsFromStatus(): StageMetric[] {
    const byStatus = (code: string) => this.statusMetrics.find((item) => item.status === code);
    const metricFromStatus = (code: string, label: string): StageMetric => {
      const data = byStatus(code);
      return {
        status: label.split(' ')[0],
        statusName: label,
        totalTransactionCount: data?.totalTransactionCount || 0,
        totalTransactionAmount: data?.totalTransactionAmount || 0
      };
    };

    return [
      {
        status: 'S1',
        statusName: 'S1 Orders Created',
        totalTransactionCount: this.summary.totalTransactions || 0,
        totalTransactionAmount: this.summary.totalTransactionAmount || 0
      },
      { status: 'S2', statusName: 'S2 Payment Initiated', totalTransactionCount: 0, totalTransactionAmount: 0 },
      { status: 'S3', statusName: 'S3 Sent to Acquirer', totalTransactionCount: 0, totalTransactionAmount: 0 },
      metricFromStatus('CAPTURED', 'S6 Captured'),
      metricFromStatus('FAIL', 'S5 Failed'),
      metricFromStatus('REFUNDED', 'S7 Refunded'),
      metricFromStatus('PARTIAL_REFUNDED', 'S8 Partial Refunded'),
      metricFromStatus('ISSETTLED', 'S9 Settled'),
      metricFromStatus('DROPED', 'S10 Droped')
    ];
  }

  get failureStats(): { totalCount: number; totalAmount: number } {
    return this.failureReasonMetrics.reduce(
      (acc, m) => ({ totalCount: acc.totalCount + m.totalTransactionCount, totalAmount: acc.totalAmount + m.totalTransactionAmount }),
      { totalCount: 0, totalAmount: 0 }
    );
  }

  get totalTransactionsDisplay(): number {
    return this.stageMetrics[0]?.totalTransactionCount || this.summary.totalTransactions || 0;
  }

  get rateStats(): { total: number; captured: number; failed: number; successRate: number; failureRate: number } {
    const get = (s: string) => this.statusMetrics.find(m => m.status === s)?.totalTransactionCount || 0;
    const captured = this.stageMetrics.find(m => m.status === 'S6')?.totalTransactionCount ?? get('CAPTURED');
    const failed = get('FAIL');
    const total = this.totalTransactionsDisplay;
    const successRate = total > 0 ? Math.round((captured / total) * 10000) / 100 : 0;
    const failureRate = total > 0 ? Math.round((failed / total) * 10000) / 100 : 0;
    return { total, captured, failed, successRate, failureRate };
  }

  private showToastMsg(msg: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = msg;
    this.toastType = type;
    this.showToast = true;
    setTimeout(() => { this.showToast = false; this.cdr.detectChanges(); }, 4000);
  }
}
