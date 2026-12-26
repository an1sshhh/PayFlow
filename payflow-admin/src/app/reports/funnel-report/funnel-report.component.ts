/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef, HostListener, viewChild } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { Subject, forkJoin, of, takeUntil } from 'rxjs';
import { catchError } from 'rxjs/operators';
import type { EChartsOption } from 'echarts';

// VMS Components
import { VmsDatePickerComponent } from '../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsChartCardComponent } from '../../shared/components/data-components/vms-charts/vms-chart-card.component';
import { VmsSelectComponent } from '../../shared/components/forms-components/vms-select/vms-select.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { FunnelReportScheduleComponent } from './schedule/funnel-report-schedule.component';
import { VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';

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
    CommonModule,
    FormsModule,
    RouterModule,
    VmsChartCardComponent,
    VmsDatePickerComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    VmsSelectComponent,
    FunnelReportScheduleComponent
  ],
  templateUrl: './funnel-report.component.html',
  styleUrl: './funnel-report.component.scss',
  providers: [DatePipe]
})
export class FunnelReportComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly destroy$ = new Subject<void>();

  readonly fromDatePicker = viewChild<VmsDatePickerComponent>('fromDatePicker');
  readonly toDatePicker = viewChild<VmsDatePickerComponent>('toDatePicker');

  API_URL = environment.apiUrl;
  maxDate: Date = new Date();

  activeTab: 'view' | 'schedule' = (localStorage.getItem('funnelReportTab') as 'view' | 'schedule') || 'view';

  // Filters
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? '',
    to_date:   this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? '',
    merchant_id:  '',
    acquirer_id:  '',
    payment_type: '',
    curr_code:    ''
  };

  // Dropdown options
  merchants: any[] = [];
  acquirers: any[] = [];

  selectedCurrencyOption: VmsSelectOption = { id: '', itemName: 'All Currencies' };
  selectedMerchantOption: VmsSelectOption = { id: '', itemName: 'All Merchants' };
  selectedAcquirerOption: VmsSelectOption = { id: '', itemName: 'All Acquirers' };

  readonly paymentTypeOptions = [
    { id: '', label: 'All Payment Types' },
    { id: 'CARD',           label: 'Card' },
    { id: 'CC',             label: 'Credit Card' },
    { id: 'DC',             label: 'Debit Card' },
    { id: 'UPI',            label: 'UPI' },
    { id: 'NB',             label: 'Net Banking' },
    { id: 'WL',             label: 'Wallet' },
    { id: 'EMI',            label: 'EMI' },
    { id: 'POINTS',         label: 'Points' },
    { id: 'POINT_TO_POINT', label: 'Point-to-Point' },
    { id: 'Points',         label: 'Points (Loyalty)' },
    { id: 'APPLEPAY',       label: 'Apple Pay' },
    { id: 'SAMSUNGPAY',     label: 'Samsung Pay' }
  ];

  readonly currencyOptions = [
    { id: '', label: 'All Currencies' },
    { id: 'AED', label: 'AED' },
    { id: 'INR', label: 'INR' },
    { id: 'USD', label: 'USD' },
    { id: 'BHD', label: 'BHD' },
    { id: 'KWD', label: 'KWD' },
    { id: 'OMR', label: 'OMR' },
    { id: 'QAR', label: 'QAR' },
    { id: 'SAR', label: 'SAR' }
  ];

  get currencySelectOptions(): VmsSelectOption[] {
    return this.currencyOptions.map(opt => ({ id: opt.id, itemName: opt.label }));
  }

  get merchantSelectOptions(): VmsSelectOption[] {
    return [
      { id: '', itemName: 'All Merchants' },
      ...this.merchants.map(m => ({ id: m._id, itemName: m.name || m.mid || m._id }))
    ];
  }

  get acquirerSelectOptions(): VmsSelectOption[] {
    return [
      { id: '', itemName: 'All Acquirers' },
      ...this.acquirers.map(a => ({ id: a._id, itemName: a.name || a._id }))
    ];
  }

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
  showStatusDistribution = false;
  showStatusMetrics = false;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  ngOnInit(): void {
    this.loadDropdowns();
    this.fetchReport();
  }

  saveTab(tab: 'view' | 'schedule'): void {
    localStorage.setItem('funnelReportTab', tab);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private loadDropdowns(): void {
    // Load merchants
    this.apiService.post(`${this.API_URL}/base/list`, { model: 'merchant', fields: ['_id', 'name', 'mid'] })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.merchants = res?.data?.items || res?.data || [];
          this.cdr.detectChanges();
        },
        error: () => { /* silently ignore — dropdowns are optional filters */ }
      });

    // Load acquirers
    this.apiService.post(`${this.API_URL}/base/list`, { model: 'acquirer', fields: ['_id', 'name'] })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.acquirers = res?.data?.items || res?.data || [];
          this.cdr.detectChanges();
        },
        error: () => { /* silently ignore */ }
      });
  }

  fetchReport(): void {
    if (this.isLoading) return;

    // Build query params
    const params: Record<string, string> = {
      from_date: this.search_filter.from_date,
      to_date:   this.search_filter.to_date
    };
    if (this.search_filter.merchant_id)  params['merchant_id']  = this.search_filter.merchant_id;
    if (this.search_filter.acquirer_id)  params['acquirer_id']  = this.search_filter.acquirer_id;
    if (this.search_filter.payment_type) params['payment_type'] = this.search_filter.payment_type;
    if (this.search_filter.curr_code)    params['curr_code']    = this.search_filter.curr_code;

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

          this.selectedCurrencyOption = this.currencySelectOptions.find(option => String(option.id) === String(this.search_filter.curr_code)) ?? { id: '', itemName: 'All Currencies' };
          this.selectedMerchantOption = this.merchantSelectOptions.find(option => String(option.id) === String(this.search_filter.merchant_id)) ?? { id: '', itemName: 'All Merchants' };
          this.selectedAcquirerOption = this.acquirerSelectOptions.find(option => String(option.id) === String(this.search_filter.acquirer_id)) ?? { id: '', itemName: 'All Acquirers' };

          if (!this.stageMetrics.length && this.statusMetrics.length) {
            this.stageMetrics = this.buildFallbackStageMetricsFromStatus();
          }

          this.buildStatusPieOptions();
          this.buildFailureReasonPieOptions();
          this.buildStageWisePieOptions();
          this.isLoading  = false;
          this.hasFetched = true;
          this.cdr.detectChanges();
        },
        error: (_err: any) => {
          this.isLoading  = false;
          this.hasFetched = true;
          this.showToastMsg('Failed to fetch funnel report. Please try again.', 'error');
          this.cdr.detectChanges();
        }
      });
  }

  exportCsv(): void {
    const params: Record<string, string> = {
      from_date: this.search_filter.from_date,
      to_date:   this.search_filter.to_date
    };
    if (this.search_filter.merchant_id)  params['merchant_id']  = this.search_filter.merchant_id;
    if (this.search_filter.acquirer_id)  params['acquirer_id']  = this.search_filter.acquirer_id;
    if (this.search_filter.payment_type) params['payment_type'] = this.search_filter.payment_type;
    if (this.search_filter.curr_code)    params['curr_code']    = this.search_filter.curr_code;

    const queryString = new URLSearchParams(params).toString();
    const url = `${this.API_URL}/base/funnel-report/export?${queryString}`;
    window.open(url, '_blank');
  }

  resetFilters(): void {
    this.search_filter = {
      from_date:    this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? '',
      to_date:      this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? '',
      merchant_id:  '',
      acquirer_id:  '',
      payment_type: '',
      curr_code:    ''
    };
    this.selectedCurrencyOption = { id: '', itemName: 'All Currencies' };
    this.selectedMerchantOption = { id: '', itemName: 'All Merchants' };
    this.selectedAcquirerOption = { id: '', itemName: 'All Acquirers' };
    this.fetchReport();
  }

  onFromDateChange(date: any): void {
    this.search_filter.from_date = this.datePipe.transform(date, 'yyyy-MM-dd') ?? this.search_filter.from_date;
  }

  onToDateChange(date: any): void {
    this.search_filter.to_date = this.datePipe.transform(date, 'yyyy-MM-dd') ?? this.search_filter.to_date;
  }

  // Keep this behavior local to Funnel Report: close open calendars on outside click.
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const clickedInsideDatePicker = !!target.closest('vms-date-picker');
    if (!clickedInsideDatePicker) {
      this.closeDatePickers();
    }
  }

  private closeDatePickers(): void {
    const fromDatePicker = this.fromDatePicker();
    if (fromDatePicker) fromDatePicker.dropdownVisible = false;
    const toDatePicker = this.toDatePicker();
    if (toDatePicker) toDatePicker.dropdownVisible = false;
  }

  onCurrencySelect(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.search_filter.curr_code = id || '';
    this.selectedCurrencyOption = this.currencySelectOptions.find(option => String(option.id) === String(id)) ?? { id: '', itemName: 'All Currencies' };
  }

  onViewMerchantSelect(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.search_filter.merchant_id = id || '';
    this.selectedMerchantOption = this.merchantSelectOptions.find(option => String(option.id) === String(id)) ?? { id: '', itemName: 'All Merchants' };
  }

  onViewAcquirerSelect(value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.search_filter.acquirer_id = id || '';
    this.selectedAcquirerOption = this.acquirerSelectOptions.find(option => String(option.id) === String(id)) ?? { id: '', itemName: 'All Acquirers' };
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

  get rateStats(): { total: number; captured: number; failed: number; dropped: number; pending: number; successRate: number; failureRate: number } {
    const get = (s: string) => this.statusMetrics.find(m => m.status === s)?.totalTransactionCount || 0;
   const captured = this.stageMetrics.find(m => m.status === 'S6')?.totalTransactionCount ?? get('CAPTURED');
    const failed   = get('FAIL') ;
    const dropped  = get('DROPED');
    const pending  = get('PENDING');
    const total    = this.totalTransactionsDisplay;
    const successRate = total > 0 ? Math.round((captured / total) * 10000) / 100 : 0;
    const failureRate = total > 0 ? Math.round((failed / total) * 10000) / 100 : 0;
    return { total, captured, failed, dropped, pending, successRate, failureRate };
  }

  exportPdf(): void {
    const params: Record<string, string> = {
      from_date: this.search_filter.from_date,
      to_date:   this.search_filter.to_date
    };
    if (this.search_filter.merchant_id)  params['merchant_id']  = this.search_filter.merchant_id;
    if (this.search_filter.acquirer_id)  params['acquirer_id']  = this.search_filter.acquirer_id;
    if (this.search_filter.payment_type) params['payment_type'] = this.search_filter.payment_type;
    if (this.search_filter.curr_code)    params['curr_code']    = this.search_filter.curr_code;

    const url = `${this.API_URL}/base/funnel-report/export-pdf?${new URLSearchParams(params).toString()}`;

    this.showToastMsg('Generating PDF, download will start shortly…', 'info');

    fetch(url, { credentials: 'include' })
      .then(r => {
        if (!r.ok) throw new Error(`Server error: ${r.status}`);
        return r.blob();
      })
      .then(blob => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `Funnel_Report_${params['from_date']}_to_${params['to_date']}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
      })
      .catch(() => this.showToastMsg('Failed to generate PDF. Please try again.', 'error'));
  }

  private showToastMsg(msg: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = msg;
    this.toastType    = type;
    this.showToast    = true;
    setTimeout(() => { this.showToast = false; this.cdr.detectChanges(); }, 4000);
  }
}
