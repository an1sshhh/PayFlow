/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { of } from 'rxjs';
import { catchError } from 'rxjs/operators';

// VMS Components
import { VmsDatePickerComponent } from '../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsEmptyStateComponent } from '../../shared/components/ui-components/vms-empty-state/vms-empty-state.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';

export interface EodRow {
  api_key: string;
  terminal_name: string;
  cashAmount: number;
  cashTxn: number;
  cashCapAmount: number;
  cashCapTxn: number;
  cashRefundAmount: number;
  cashRefundTxn: number;
  cashPtsAmount: number;
  cashPtsTxn: number;
  cashPtsCapAmount: number;
  cashPtsCapTxn: number;
  cashPtsRefundAmount: number;
  cashPtsRefundTxn: number;
  pointsAmount: number;
  pointsTxn: number;
  pointsCapAmount: number;
  pointsCapTxn: number;
  pointsRefundAmount: number;
  pointsRefundTxn: number;
  emiAmount: number;
  emiTxn: number;
  emiCapAmount: number;
  emiCapTxn: number;
  emiRefundAmount: number;
  emiRefundTxn: number;
  ptpAmount: number;
  ptpTxn: number;
  ptpCapAmount: number;
  ptpCapTxn: number;
  totalAmount: number;
  capturedAmount: number;
  successPercent: number;
  totalTxn: number;
  capturedTxn: number;
}

export interface EodCards {
  totalAmount: number;
  capturedAmount: number;
  capturedTxn: number;
  successPercent: number;
  droppedTxn: number;
  droppedPercent: number;
  refundedTxn: number;
  refundedAmount: number;
  refundedPercent: number;
  totalTxn: number;
}

export interface EodPaymentMethod {
  payment_type: string;
  totalTxn: number;
  capturedTxn: number;
  totalAmount: number;
  capturedAmount: number;
  captureRate: number;
}

export interface EodMixSegment {
  label: string;
  color: string;
  txn: number;
  amount: number;
  pct: number;
}

export interface EodDonutSegment {
  label: string;
  color: string;
  txn: number;
  pct: number;
  dashArray: string;
  dashOffset: number;
}

/* Report palette — identical to services/eod_report_email.service.js so the
 * admin page, the PDF download and the scheduled email all speak one colour
 * system: a colour always means the same payment method. */
const PM_LABELS: Record<string, string> = {
  'CARD':           'Cash',
  'Points + CARD':  'Cash+Points',
  'Points':         'Points',
  'EMI':            'EMI',
  'POINT_TO_POINT': 'Point to Point',
  'Unknown':        'Dropped',
};

const PM_COLORS: Record<string, string> = {
  'CARD':           '#1A5FBE',
  'Points + CARD':  '#3CB371',
  'Points':         '#2670d8',
  'EMI':            '#C77700',
  'POINT_TO_POINT': '#0E8AA3',
  'Dropped':        '#94A3B8',
};

// Captured-mix segment mapping: one entry per payment method, pointing at the
// captured-only txn/amount fields on EodRow.
const MIX_METHODS: Array<{ key: string; txnField: keyof EodRow; amtField: keyof EodRow }> = [
  { key: 'CARD',           txnField: 'cashCapTxn',    amtField: 'cashCapAmount' },
  { key: 'Points + CARD',  txnField: 'cashPtsCapTxn', amtField: 'cashPtsCapAmount' },
  { key: 'Points',         txnField: 'pointsCapTxn',  amtField: 'pointsCapAmount' },
  { key: 'EMI',            txnField: 'emiCapTxn',     amtField: 'emiCapAmount' },
  { key: 'POINT_TO_POINT', txnField: 'ptpCapTxn',     amtField: 'ptpCapAmount' },
];

// Payment types excluded from the captured-mix donut. 'Unknown' is a catch-all
// bucket, not a settled payment method, so it is not meaningful in a
// share-of-captured chart. (Same rule as the scheduled PDF.)
const DONUT_EXCLUDED_TYPES = new Set(['Unknown']);

// PayFlow brand logo (src/assets/images/vepaylogo.svg) inlined as a data URI so it
// renders inside the generated print document, which has no access to bundled assets.
const VEPAY_LOGO_DATA_URI = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxOTIiIGhlaWdodD0iMTA0IiB2aWV3Qm94PSIwIDAgMTkyIDEwNCI+CiAgPGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMTYgMzIpIHNjYWxlKDEpIj4KICA8ZGVmcz4KICAgIDxsaW5lYXJHcmFkaWVudCBpZD0iZm9sZCIgeDI9IjAuOCIgeTI9IjEiPgogICAgICA8c3RvcCBzdG9wLWNvbG9yPSIjNjNjYWZmIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMjc2NmZhIi8+CiAgICA8L2xpbmVhckdyYWRpZW50PgogIDwvZGVmcz4KICA8cGF0aCBmaWxsPSJ1cmwoI2ZvbGQpIiBkPSJNOCAzaDE4YTExIDExIDAgMCAxIDAgMjJIMTVsMi04aDlhMyAzIDAgMCAwIDAtNkg2eiIvPgogIDxwYXRoIGZpbGw9IiM0Mzg2ZmYiIGQ9Ik01IDE1aDlMOSAzN0gweiIgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMikiLz4KICA8cGF0aCBmaWxsPSIjNGFlMmJiIiBkPSJNMTQgMjloMTBsLTkgOGgtM3oiLz4KICA8L2c+CiAgPHRleHQgeD0iNjQiIHk9IjYxLjgiIGZpbGw9IiMwZDFiMmEiIGZvbnQtZmFtaWx5PSJBcmlhbCwgSGVsdmV0aWNhLCBzYW5zLXNlcmlmIiBmb250LXNpemU9IjI4IiBmb250LXdlaWdodD0iNzAwIiBsZXR0ZXItc3BhY2luZz0iLTEiPlBheUZsb3c8L3RleHQ+Cjwvc3ZnPgo=';

@Component({
  selector: 'app-eod-report',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    VmsDatePickerComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    VmsButtonComponent,
    VmsEmptyStateComponent
  ],
  templateUrl: './eod-report.component.html',
  styleUrl: './eod-report.component.scss',
  providers: [DatePipe]
})
export class EodReportComponent implements OnInit {
  /** Above this terminal count the UI tightens row/chip spacing (same rule as the scheduled PDF). */
  readonly DENSE_ROW_THRESHOLD = 9;

  /** Donut geometry — must match the SVG in the template (r=50 → C = 2πr). */
  private readonly DONUT_CIRC = 2 * Math.PI * 50;

  /** Shared legend decoding every stacked bar (same mapping as the scheduled PDF). */
  get mixLegend(): Array<{ label: string; color: string }> {
    return MIX_METHODS.map(m => ({
      label: PM_LABELS[m.key] ?? m.key,
      color: PM_COLORS[m.key] ?? '#9ca3af'
    }));
  }

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  // Filter model
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? new Date().toISOString().split('T')[0],
    to_date:   this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? new Date().toISOString().split('T')[0]
  };

  maxDate: Date = new Date();

  // Data
  cards: EodCards = {
    totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0,
    droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0,
    refundedPercent: 0, totalTxn: 0
  };
  rows: EodRow[] = [];
  grandTotal: EodRow | null = null;
  paymentMethods: EodPaymentMethod[] = [];

  // State
  isLoading = false;
  hasFetched = false;
  isResetting = false;
  isExporting = false;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Download dropdown
  showDownloadMenu = false;



  ngOnInit(): void {
    this.fetchReport();
  }

  onFromDateChange(date: any): void {
    this.search_filter.from_date = this.datePipe.transform(date, 'yyyy-MM-dd') ?? this.search_filter.from_date;
  }

  onToDateChange(date: any): void {
    this.search_filter.to_date = this.datePipe.transform(date, 'yyyy-MM-dd') ?? this.search_filter.to_date;
  }

  get isDenseMode(): boolean {
    return this.rows.length > this.DENSE_ROW_THRESHOLD;
  }

  fetchReport(): void {
    this.isLoading = true;
    this.hasFetched = false;
    const params = `from_date=${this.search_filter.from_date}&to_date=${this.search_filter.to_date}`;
    this.apiService.get(`${environment.apiUrl}/base/eod-report?${params}`).subscribe({
      next: (res: any) => {
        if (res?.status && res?.data) {
          this.cards = res.data.cards;
          this.rows  = res.data.rows || [];
          this.paymentMethods = res.data.paymentMethods || [];
          this.computeGrandTotal();
        } else {
          this.rows = [];
          this.grandTotal = null;
          this.paymentMethods = [];
          this.cards = {
            totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0,
            droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0,
            refundedPercent: 0, totalTxn: 0
          };
        }
        this.hasFetched = true;
        this.isLoading  = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('EOD Report fetch error:', err);
        this.showToastMessage('Failed to fetch EOD report data.', 'error');
        this.isLoading  = false;
        this.hasFetched = true;
        this.cdr.detectChanges();
      }
    });
  }

  computeGrandTotal(): void {
    if (!this.rows.length) { this.grandTotal = null; return; }
    const gt: EodRow = {
      api_key: '', terminal_name: 'GRAND TOTAL',
      cashAmount: 0, cashTxn: 0, cashCapAmount: 0, cashCapTxn: 0, cashRefundAmount: 0, cashRefundTxn: 0,
      cashPtsAmount: 0, cashPtsTxn: 0, cashPtsCapAmount: 0, cashPtsCapTxn: 0, cashPtsRefundAmount: 0, cashPtsRefundTxn: 0,
      pointsAmount: 0, pointsTxn: 0, pointsCapAmount: 0, pointsCapTxn: 0, pointsRefundAmount: 0, pointsRefundTxn: 0,
      emiAmount: 0, emiTxn: 0, emiCapAmount: 0, emiCapTxn: 0, emiRefundAmount: 0, emiRefundTxn: 0,
      ptpAmount: 0, ptpTxn: 0, ptpCapAmount: 0, ptpCapTxn: 0,
      totalAmount: 0, capturedAmount: 0, successPercent: 0, totalTxn: 0, capturedTxn: 0
    };
    for (const r of this.rows) {
      gt.cashAmount          += r.cashAmount;
      gt.cashTxn             += r.cashTxn;
      gt.cashCapAmount       += r.cashCapAmount || 0;
      gt.cashCapTxn          += r.cashCapTxn || 0;
      gt.cashRefundAmount    += r.cashRefundAmount;
      gt.cashRefundTxn       += r.cashRefundTxn;
      gt.cashPtsAmount       += r.cashPtsAmount;
      gt.cashPtsTxn          += r.cashPtsTxn;
      gt.cashPtsCapAmount    += r.cashPtsCapAmount || 0;
      gt.cashPtsCapTxn       += r.cashPtsCapTxn || 0;
      gt.cashPtsRefundAmount += r.cashPtsRefundAmount;
      gt.cashPtsRefundTxn    += r.cashPtsRefundTxn;
      gt.pointsAmount        += r.pointsAmount;
      gt.pointsTxn           += r.pointsTxn;
      gt.pointsCapAmount     += r.pointsCapAmount || 0;
      gt.pointsCapTxn        += r.pointsCapTxn || 0;
      gt.pointsRefundAmount  += r.pointsRefundAmount;
      gt.pointsRefundTxn     += r.pointsRefundTxn;
      gt.emiAmount           += r.emiAmount;
      gt.emiTxn              += r.emiTxn;
      gt.emiCapAmount        += r.emiCapAmount || 0;
      gt.emiCapTxn           += r.emiCapTxn || 0;
      gt.emiRefundAmount     += r.emiRefundAmount;
      gt.emiRefundTxn        += r.emiRefundTxn;
      gt.ptpAmount           += r.ptpAmount;
      gt.ptpTxn              += r.ptpTxn;
      gt.ptpCapAmount        += r.ptpCapAmount || 0;
      gt.ptpCapTxn           += r.ptpCapTxn || 0;
      gt.totalAmount         += r.totalAmount;
      gt.capturedAmount      += r.capturedAmount;
      gt.totalTxn            += r.totalTxn;
      gt.capturedTxn         += r.capturedTxn;
    }
    gt.successPercent = gt.totalTxn > 0 ? +((gt.capturedTxn / gt.totalTxn) * 100).toFixed(1) : 0;
    this.grandTotal   = gt;
  }

  /** Fills an EodRow with zeros so demo rows only need to spell out the interesting fields. */
  private demoRow(p: Partial<EodRow>): EodRow {
    return {
      api_key: '', terminal_name: 'Unknown',
      cashAmount: 0, cashTxn: 0, cashCapAmount: 0, cashCapTxn: 0, cashRefundAmount: 0, cashRefundTxn: 0,
      cashPtsAmount: 0, cashPtsTxn: 0, cashPtsCapAmount: 0, cashPtsCapTxn: 0, cashPtsRefundAmount: 0, cashPtsRefundTxn: 0,
      pointsAmount: 0, pointsTxn: 0, pointsCapAmount: 0, pointsCapTxn: 0, pointsRefundAmount: 0, pointsRefundTxn: 0,
      emiAmount: 0, emiTxn: 0, emiCapAmount: 0, emiCapTxn: 0, emiRefundAmount: 0, emiRefundTxn: 0,
      ptpAmount: 0, ptpTxn: 0, ptpCapAmount: 0, ptpCapTxn: 0,
      totalAmount: 0, capturedAmount: 0, successPercent: 0, totalTxn: 0, capturedTxn: 0,
      ...p
    };
  }

  /** Realistic sample data so the report UI can be previewed without live transactions. */
  private loadDemoData(): void {
    this.cards = {
      totalAmount: 610600.50, capturedAmount: 352800.25,
      capturedTxn: 800, successPercent: 79.6,
      droppedTxn: 177, droppedPercent: 17.6,
      refundedTxn: 16, refundedAmount: 4800.50, refundedPercent: 1.6,
      totalTxn: 1005
    };
    this.rows = [
      this.demoRow({
        api_key: 'ak_demo_tid_001', terminal_name: 'Al Qusais Kiosk',
        cashAmount: 45230.50, cashTxn: 120, cashCapAmount: 40110.25, cashCapTxn: 104, cashRefundAmount: 620.00, cashRefundTxn: 3,
        totalAmount: 45230.50, capturedAmount: 40110.25, successPercent: 86.7, totalTxn: 120, capturedTxn: 104
      }),
      this.demoRow({
        api_key: 'ak_demo_tid_002', terminal_name: 'Marina Mall Counter',
        cashAmount: 128400.00, cashTxn: 210, cashCapAmount: 119880.00, cashCapTxn: 198, cashRefundAmount: 1850.50, cashRefundTxn: 5,
        cashPtsAmount: 22400.00, cashPtsTxn: 64, cashPtsCapAmount: 19850.00, cashPtsCapTxn: 56,
        totalAmount: 150800.00, capturedAmount: 139730.00, successPercent: 92.7, totalTxn: 274, capturedTxn: 254
      }),
      this.demoRow({
        api_key: 'ak_demo_tid_003', terminal_name: 'Airport T2 Express',
        cashAmount: 8920.00, cashTxn: 28, cashCapAmount: 7360.00, cashCapTxn: 22,
        cashPtsAmount: 15400.00, cashPtsTxn: 44, cashPtsCapAmount: 12100.00, cashPtsCapTxn: 35, cashPtsRefundAmount: 310.00, cashPtsRefundTxn: 1,
        pointsAmount: 9800.00, pointsTxn: 38, pointsCapAmount: 7420.00, pointsCapTxn: 29,
        ptpAmount: 5600.00, ptpTxn: 12, ptpCapAmount: 4480.00, ptpCapTxn: 9,
        totalAmount: 39720.00, capturedAmount: 31360.00, successPercent: 77.9, totalTxn: 122, capturedTxn: 95
      }),
      this.demoRow({
        api_key: 'ak_demo_tid_004', terminal_name: 'Deira City Centre',
        cashPtsAmount: 34500.00, cashPtsTxn: 88, cashPtsCapAmount: 27600.00, cashPtsCapTxn: 70, cashPtsRefundAmount: 540.00, cashPtsRefundTxn: 2,
        pointsAmount: 21250.00, pointsTxn: 61, pointsCapAmount: 15600.00, pointsCapTxn: 45,
        emiAmount: 156000.00, emiTxn: 52,   // EMI attempted but 0 captured → triggers the failure alert
        totalAmount: 211750.00, capturedAmount: 43200.00, successPercent: 57.2, totalTxn: 201, capturedTxn: 115
      }),
      this.demoRow({
        api_key: 'ak_demo_tid_005', terminal_name: 'IBN Battuta Mall',
        cashAmount: 64100.00, cashTxn: 145, cashCapAmount: 58920.00, cashCapTxn: 131, cashRefundAmount: 1200.00, cashRefundTxn: 4,
        pointsAmount: 4300.00, pointsTxn: 15, pointsCapAmount: 2860.00, pointsCapTxn: 10,
        emiAmount: 48300.00, emiTxn: 12,   // EMI attempted but 0 captured → feeds the failure alert
        ptpAmount: 8400.00, ptpTxn: 18, ptpCapAmount: 6720.00, ptpCapTxn: 14,
        totalAmount: 125100.00, capturedAmount: 68500.00, successPercent: 81.6, totalTxn: 190, capturedTxn: 155
      }),
      this.demoRow({
        api_key: 'ak_demo_tid_006', terminal_name: 'Online Portal AE',
        pointsAmount: 15600.00, pointsTxn: 52, pointsCapAmount: 11700.00, pointsCapTxn: 39, pointsRefundAmount: 280.00, pointsRefundTxn: 1,
        ptpAmount: 22400.00, ptpTxn: 46, ptpCapAmount: 18200.00, ptpCapTxn: 38,
        totalAmount: 38000.00, capturedAmount: 29900.00, successPercent: 78.6, totalTxn: 98, capturedTxn: 77
      }),
      this.demoRow({
        api_key: 'ak_demo_tid_007', terminal_name: 'Fujairah Standalone'  // idle terminal — zero activity
      })
    ];
    this.paymentMethods = [
      { payment_type: 'CARD',           totalTxn: 503, capturedTxn: 455, totalAmount: 246650.50, capturedAmount: 226270.25, captureRate: 90.5 },
      { payment_type: 'Points + CARD',  totalTxn: 196, capturedTxn: 161, totalAmount: 72300.00,  capturedAmount: 59550.00,  captureRate: 82.1 },
      { payment_type: 'Points',         totalTxn: 166, capturedTxn: 123, totalAmount: 50950.00,  capturedAmount: 37580.00,  captureRate: 74.1 },
      { payment_type: 'EMI',            totalTxn: 64,  capturedTxn: 0,   totalAmount: 204300.00, capturedAmount: 0,         captureRate: 0 },
      { payment_type: 'POINT_TO_POINT', totalTxn: 76,  capturedTxn: 61,  totalAmount: 36400.00,  capturedAmount: 29400.00,  captureRate: 80.3 }
    ];
    this.computeGrandTotal();
    this.hasFetched = true;
    this.isLoading  = false;
    this.showToastMessage('Demo data loaded for preview — no live transactions for this range.', 'info');
    this.cdr.detectChanges();
  }

  /** Settlement amounts: always two decimal places, so fils are never dropped
   *  and right-aligned currency columns line up. (Same as the scheduled PDF.) */
  formatMoney(value: number): string {
    return Number(value || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  formatAmount(value: number): string {
    if (!value) return '0';
    return value.toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  formatCompactAmount(value: number): string {
    if (!value) return '0';
    if (value >= 1_000_000) {
      const m = value / 1_000_000;
      return (m % 1 === 0 ? m : parseFloat(m.toFixed(2))) + 'M';
    }
    if (value >= 1_000) {
      const k = value / 1_000;
      return (k % 1 === 0 ? k : parseFloat(k.toFixed(1))) + 'K';
    }
    return value.toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  /** Capture rate: >60% healthy, 50-60% watch, <50% critical. */
  rateColor(p: number): string {
    if (p > 60) return '#3CB371';
    if (p >= 50) return '#C77700';
    return '#A8531B';
  }

  /** Same scale, lifted so it stays legible on the navy grand-total row. */
  rateColorOnDark(p: number): string {
    if (p > 60) return '#4ECB8B';
    if (p >= 50) return '#E8A33D';
    return '#E07A3F';
  }

  getPaymentMethodLabel(pt: string): string {
    return PM_LABELS[pt] ?? pt;
  }

  getPaymentMethodColor(pt: string): string {
    return PM_COLORS[pt] ?? '#9ca3af';
  }

  /** Captured payment mix for one terminal row (stacked bar + chips).
   *  Every payment method is listed on every terminal, including the ones
   *  that captured nothing, so the row reads as a complete ledger. */
  buildMixData(r: EodRow): EodMixSegment[] {
    const methods = MIX_METHODS.map(m => ({
      key: m.key,
      txn: Number(r[m.txnField]) || 0,
      amount: Number(r[m.amtField]) || 0
    }));
    const total = methods.reduce((a, m) => a + m.txn, 0);
    return methods.map(m => ({
      label:  PM_LABELS[m.key] ?? m.key,
      color:  PM_COLORS[m.key] ?? '#9ca3af',
      txn:    m.txn,
      amount: m.amount,
      pct:    total > 0 ? +((m.txn / total) * 100).toFixed(1) : 0
    }));
  }

  /** Captured-mix donut segments — excludes the 'Unknown' catch-all bucket,
   *  mirroring the scheduled PDF. Geometry matches the template SVG (r=50). */
  get donutData(): EodDonutSegment[] {
    const donutMethods = this.paymentMethods.filter(pm => !DONUT_EXCLUDED_TYPES.has(pm.payment_type));
    const totalCapturedTxn = donutMethods.reduce((sum, p) => sum + (p.capturedTxn || 0), 0);
    let cumulative = 0;
    return donutMethods.map(pm => {
      const txn     = pm.capturedTxn || 0;
      const pct     = totalCapturedTxn > 0 ? +((txn / totalCapturedTxn) * 100).toFixed(1) : 0;
      const dash    = totalCapturedTxn > 0 ? (txn / totalCapturedTxn) * this.DONUT_CIRC : 0;
      const offset  = cumulative;
      cumulative   += dash;
      return {
        label:      PM_LABELS[pm.payment_type] ?? pm.payment_type,
        color:      PM_COLORS[pm.payment_type] ?? '#9ca3af',
        txn,
        pct,
        dashArray:  `${dash} ${this.DONUT_CIRC - dash}`,
        dashOffset: -offset
      };
    });
  }

  /** Total captured txns represented by the donut (excludes 'Unknown'). */
  get donutTotalTxn(): number {
    return this.paymentMethods
      .filter(pm => !DONUT_EXCLUDED_TYPES.has(pm.payment_type))
      .reduce((sum, p) => sum + (p.capturedTxn || 0), 0);
  }

  get emiAlert(): EodPaymentMethod | null {
    const emi = this.paymentMethods.find(p => p.payment_type === 'EMI');
    return (emi && emi.totalTxn > 0 && emi.captureRate === 0) ? emi : null;
  }

  // Escape HTML to prevent XSS in the generated print document
  private escapeHtml(value: string): string {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** Report stamp — Asia/Dubai, same format as the scheduled PDF. */
  private generatedStamp(): string {
    return new Date().toLocaleString('en-GB', {
      timeZone: 'Asia/Dubai',
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }) + ' GST';
  }

  downloadPdf(): void {
    this.showDownloadMenu = false;
    if (this.isExporting) return;
    if (!this.rows.length) {
      this.showToastMessage('No data available to download.', 'warning');
      return;
    }
    this.isExporting = true;

    const esc = (v: string | number) => this.escapeHtml(String(v));
    const fmt = (v: number) => this.formatMoney(v);
    const int = (n: number) => Number(n || 0).toLocaleString('en-AE');

    const cards          = this.cards;
    const rows           = this.rows;
    const grandTotal     = this.grandTotal;
    const paymentMethods = this.paymentMethods;
    const activeCount    = rows.filter(r => r.totalTxn > 0).length;
    const dense          = rows.length > this.DENSE_ROW_THRESHOLD;

    const fromLabel = this.datePipe.transform(this.search_filter.from_date, 'yyyy-MM-dd') ?? this.search_filter.from_date;
    const toLabel   = this.datePipe.transform(this.search_filter.to_date,   'yyyy-MM-dd') ?? this.search_filter.to_date;
    const dateRange = fromLabel === toLabel ? fromLabel : `${fromLabel} to ${toLabel}`;

    const volByValue = cards.totalAmount > 0
      ? ((cards.capturedAmount / cards.totalAmount) * 100).toFixed(1)
      : '0.0';

    // ---- Shared payment-method legend (decodes every stacked bar) -------------
    const mixLegend = MIX_METHODS.map(m =>
      `<span class="lg-item"><i style="background:${this.getPaymentMethodColor(m.key)}"></i>${esc(this.getPaymentMethodLabel(m.key))}</span>`).join('');

    // ---- Payment method capture rates ----------------------------------------
    const pmItems = paymentMethods.map(pm => {
      const color  = this.getPaymentMethodColor(pm.payment_type);
      const rColor = this.rateColor(pm.captureRate);
      const idle   = pm.totalTxn === 0;
      return `
      <div class="pm-item">
        <div class="pm-top">
          <span class="pm-dot" style="background:${esc(color)}"></span>
          <span class="pm-label">${esc(this.getPaymentMethodLabel(pm.payment_type))}</span>
          <span class="pm-frac">${int(pm.capturedTxn)}/${int(pm.totalTxn)}</span>
          <span class="pm-rate" style="color:${idle ? '#94A3B8' : rColor}">${pm.captureRate}%</span>
        </div>
        <div class="pm-track"><div class="pm-fill" style="width:${pm.captureRate}%;background:${idle ? '#E2E8F0' : color}"></div></div>
        <div class="pm-sub">AED ${esc(fmt(pm.capturedAmount))} captured of AED ${esc(fmt(pm.totalAmount))}</div>
      </div>`;
    }).join('');

    // ---- EMI exception notice ------------------------------------------------
    const emi = paymentMethods.find(p => p.payment_type === 'EMI');
    const noticeHtml = (emi && emi.totalTxn > 0 && emi.captureRate === 0) ? `
      <div class="notice">
        <span class="notice-icon">!</span>
        <span class="notice-text"><b>EMI capture failure.</b> ${int(emi.totalTxn)} transaction${emi.totalTxn === 1 ? '' : 's'}
          worth AED ${esc(fmt(emi.totalAmount))} attempted at 0% capture. Acquirer routing requires review.</span>
      </div>` : '';

    // ---- Captured-mix donut --------------------------------------------------
    // PDF donut uses r=42 geometry (viewBox 0 0 100 100), so the dash arrays are
    // computed against that circumference rather than the template's r=50 one.
    const PDF_DONUT_CIRC = 2 * Math.PI * 42;
    const donutSegments  = this.donutData;
    let pdfCumulative = 0;
    const donutSegs = donutSegments.map(s => {
      const dash   = s.pct > 0 ? (s.pct / 100) * PDF_DONUT_CIRC : 0;
      const offset = pdfCumulative;
      pdfCumulative += dash;
      return { ...s, dash, offset };
    });
    const totalCapturedTxn = this.donutTotalTxn;
    const donutHtml = totalCapturedTxn > 0 ? `
      <div class="panel side-panel">
        <div class="panel-hdr">Captured Mix</div>
        <div class="donut-wrap">
          <svg class="donut-svg" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="42" fill="none" stroke="#EEF2F7" stroke-width="13"></circle>
            ${donutSegs.filter(s => s.txn > 0).map(s =>
              `<circle cx="50" cy="50" r="42" fill="none" stroke="${s.color}" stroke-width="13"
                 stroke-dasharray="${s.dash} ${PDF_DONUT_CIRC - s.dash}" stroke-dashoffset="${-s.offset}"
                 transform="rotate(-90 50 50)"></circle>`).join('')}
            <text x="50" y="48" text-anchor="middle" class="donut-num">${int(totalCapturedTxn)}</text>
            <text x="50" y="59" text-anchor="middle" class="donut-cap">CAPTURED TXNS</text>
          </svg>
          <div class="donut-legend">
            ${donutSegments.map(s => `
              <div class="dl-row">
                <span class="dl-dot" style="background:${s.color}"></span>
                <span class="dl-lbl">${esc(s.label)}</span>
                <span class="dl-txn">${int(s.txn)}</span>
                <span class="dl-pct">${s.pct}%</span>
              </div>`).join('')}
          </div>
        </div>
      </div>` : '';

    // ---- Terminal rows -------------------------------------------------------
    const buildMixHtml = (r: EodRow, onDark: boolean): string => {
      const methods = this.buildMixData(r);
      // A zero-share method has no drawable width, so the bar carries only the
      // methods that captured; the chips below carry the full list.
      const segs = methods.filter(m => m.txn > 0).map(m =>
        `<span class="mix-seg" style="width:${m.pct}%;background:${m.color}">${
          m.pct >= 14 ? `<span class="mix-seg-pct">${m.pct.toFixed(0)}%</span>` : ''}</span>`).join('');
      const chips = methods.map(m => `
          <span class="mix-chip">
            <i style="background:${m.color}"></i>
            <b>${esc(m.label)}</b>
            <span class="mix-chip-pct">${m.pct.toFixed(1)}%</span>
            <small>${int(m.txn)} txn &middot; AED ${esc(fmt(m.amount))}</small>
          </span>`).join('');
      return `<div class="mix-wrap">
          <div class="mix-bar">${segs}</div>
          <div class="mix-chips${onDark ? ' on-dark' : ''}">${chips}</div>
        </div>`;
    };

    const buildRowHtml = (r: EodRow, index: number, isGt: boolean): string => {
      const rate   = isGt ? this.rateColorOnDark(r.successPercent) : this.rateColor(r.successPercent);
      const amount = 'AED ' + esc(fmt(r.capturedAmount));
      const rateCell = `<span class="rate-mini">
                 <span class="rate-track${isGt ? ' on-dark' : ''}"><span class="rate-fill" style="width:${r.successPercent}%;background:${rate}"></span></span>
                 <span class="rate-val" style="color:${rate}">${r.successPercent}%</span>
               </span>`;
      return `
      <div class="trow${isGt ? ' gt' : ''}">
        <div class="t-idx">${isGt ? '' : index + 1}</div>
        <div class="t-name">${isGt ? 'Grand Total' : esc(r.terminal_name)}${
          isGt ? `<span class="t-sub">${rows.length} terminals &middot; ${activeCount} active</span>` : ''}</div>
        <div class="t-val">${int(r.totalTxn)}</div>
        <div class="t-val t-cap">${int(r.capturedTxn)}</div>
        <div class="t-val t-amt">${amount}</div>
        <div class="t-rate">${rateCell}</div>
        ${buildMixHtml(r, isGt)}
      </div>`;
    };

    const terminalRows = rows.map((r, i) => buildRowHtml(r, i, false)).join('');
    const gtRowHtml    = grandTotal ? buildRowHtml(grandTotal, -1, true) : '';

    /* Dense mode tightens rows, type and chip spacing rather than dropping any
       of the figures, keeping the report inside the one-page clip. */
    const DENSE_MODE_CSS = `
    .trow        { padding: 6px 12px; }
    .t-name      { font-size: 21px; }
    .t-val       { font-size: 23px; }
    .mix-wrap    { margin-top: 4px; }
    .mix-bar     { height: 11px; }
    .mix-chips   { gap: 4px 12px; margin-top: 4px; }
    .mix-chip    { font-size: 14px; }
    .mix-chip small { font-size: 12px; }
    .col-side    { width: 23%; }
    .donut-svg   { width: 156px; height: 156px; }
  `;
    const ROOMY_MODE_CSS = `
    .trow        { padding: 9px 14px; }
    .col-side    { width: 26%; }
    .donut-svg   { width: 196px; height: 196px; }
    .pm-list     { gap: 16px; }
  `;

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <title>ENBD End-of-Day Settlement Report – ${esc(dateRange)}</title>
  <style>
    @page { size: 1400px 900px; margin: 8mm 10mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { overflow: hidden; }
    body {
      font-family: Arial, Helvetica, sans-serif;
      font-size: 18px; line-height: 1.3; color: #16202E; background: #FFFFFF;
      width: 1324px; height: 836px; overflow: hidden;
      text-rendering: geometricPrecision; -webkit-font-smoothing: antialiased;
    }
    #report-root { transform-origin: top left; width: 1000px; display: flex; flex-direction: column; }

    /* ================= Masthead ================= */
    .masthead {
      display: flex; justify-content: space-between; align-items: center;
      background: #0D1B2A; border-radius: 8px 8px 0 0; padding: 14px 20px;
    }
    .mh-plate { background: #FFFFFF; border-radius: 7px; padding: 10px 20px; display: flex; align-items: center; }
    .brand-logo { height: 54px; width: auto; display: block; }
    .mh-right { text-align: right; }
    .mh-title { font-size: 27px; font-weight: 800; color: #FFFFFF; letter-spacing: -0.3px; }
    .mh-period { font-size: 17px; font-weight: 700; color: #9DB2CC; margin-top: 4px; }
    .mh-meta { font-size: 15px; font-weight: 700; color: #7E96B4; margin-top: 6px; letter-spacing: 0.2px; }
    .mh-meta i { display: inline-block; width: 1px; height: 11px; background: #3A4E67;
      margin: 0 9px; vertical-align: -1px; font-style: normal; }
    .mh-accent { height: 4px; background: linear-gradient(90deg, #1A5FBE 0%, #2E86D8 55%, #3CB371 100%);
      margin-bottom: 9px; }

    /* ================= KPI cards ================= */
    .kpi-row { display: flex; gap: 8px; margin-bottom: 9px; }
    .kpi {
      flex: 1; min-width: 0; background: #F5F8FC;
      border: 1px solid #E2E8F0; border-left: 4px solid #1A5FBE;
      border-radius: 5px; padding: 9px 13px 10px;
    }
    .kpi.k-ok   { border-left-color: #3CB371; }
    .kpi.k-warn { border-left-color: #C77700; }
    .kpi.k-info { border-left-color: #5A7391; }
    .kpi-label { font-size: 15px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase;
      color: #64748B; margin-bottom: 5px; }
    .kpi-value { font-size: 34px; font-weight: 800; line-height: 1.05; letter-spacing: -0.8px; color: #0D1B2A; }
    .kpi-value .cur { font-size: 17px; font-weight: 800; color: #64748B; margin-right: 4px; letter-spacing: 0; }
    .kpi-value.v-ok   { color: #3CB371; }
    .kpi-value.v-warn { color: #C77700; }
    .kpi-value.v-info { color: #5A7391; }
    .kpi-sub { font-size: 16px; font-weight: 700; color: #64748B; margin-top: 5px; }
    .kpi-sub b { color: #16202E; }
    .kpi-meter { height: 4px; background: #DCE3ED; border-radius: 2px; overflow: hidden; margin-top: 7px; }
    .kpi-meter span { display: block; height: 100%; border-radius: 2px; background: #1A5FBE; }

    /* ================= Main split ================= */
    .main { display: flex; gap: 9px; align-items: stretch; flex: 1 1 auto; min-height: 0; }
    .col-main { flex: 1; min-width: 0; display: flex; }
    .table-panel { display: flex; flex-direction: column; width: 100%; }
    .trows { flex: 1 1 auto; }
    .col-side { width: 25%; flex-shrink: 0; display: flex; flex-direction: column; gap: 9px; }
    .col-side .side-panel:last-child { flex: 1 1 auto; }

    .panel { border: 1px solid #E2E8F0; border-radius: 6px; overflow: hidden; background: #FFFFFF; }
    .panel-hdr {
      background: #0D1B2A; color: #FFFFFF; padding: 8px 14px;
      font-size: 19px; font-weight: 800; letter-spacing: 0.8px; text-transform: uppercase;
      display: flex; align-items: center; gap: 12px;
    }
    .panel-hdr .hdr-note { font-size: 15px; font-weight: 700; letter-spacing: 0.3px;
      text-transform: none; color: #9DB2CC; }
    .panel-legend { margin-left: auto; display: flex; gap: 13px; }
    .lg-item { display: flex; align-items: center; gap: 5px; font-size: 14px; font-weight: 700;
      letter-spacing: 0.2px; text-transform: none; color: #9DB2CC; white-space: nowrap; }
    .lg-item i { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }

    /* ================= Terminal rows ================= */
    .thead, .trow {
      display: grid;
      grid-template-columns: 34px minmax(0, 1fr) 104px 104px 172px 190px;
      align-items: center; column-gap: 12px;
    }
    .thead {
      background: #F5F8FC; border-bottom: 1px solid #E2E8F0;
      padding: 6px 14px; font-size: 14px; font-weight: 800;
      letter-spacing: 0.7px; text-transform: uppercase; color: #64748B;
    }
    .thead span:nth-child(n+3) { text-align: right; }
    .trow { padding: 8px 14px; border-bottom: 1px solid #EEF2F7; row-gap: 5px; page-break-inside: avoid; }
    .trows .trow:nth-child(even) { background: #FBFCFE; }
    .t-idx  { font-size: 15px; font-weight: 700; color: #94A3B8; text-align: right; }
    .t-name { font-size: 23px; font-weight: 800; color: #0D1B2A; min-width: 0;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .t-sub  { display: block; font-size: 14px; font-weight: 700; letter-spacing: 0.4px;
      color: #9DB2CC; text-transform: uppercase; margin-top: 2px; }
    .t-val  { font-size: 25px; font-weight: 800; color: #16202E; text-align: right; white-space: nowrap; }
    .t-cap  { color: #3CB371; }
    .t-amt  { color: #0D1B2A; }
    .t-rate { text-align: right; }
    .t-empty { padding: 40px 0; text-align: center; font-size: 20px; color: #94A3B8; }

    .rate-mini  { display: inline-flex; align-items: center; gap: 9px; justify-content: flex-end; width: 100%; }
    .rate-track { flex: 1; min-width: 0; max-width: 104px; height: 9px; background: #DDE4EE;
      border-radius: 5px; overflow: hidden; }
    .rate-track.on-dark { background: rgba(255,255,255,0.22); }
    .rate-fill  { display: block; height: 100%; border-radius: 5px; }
    .rate-val   { font-size: 23px; font-weight: 800; min-width: 66px; text-align: right; white-space: nowrap; }

    /* Stacked captured-mix bar, spanning the full row width under the metrics. */
    .mix-wrap { grid-column: 1 / -1; margin-top: 3px; }
    .mix-bar  { display: flex; height: 13px; border-radius: 3px; overflow: hidden; background: #EEF2F7; }
    .mix-seg  { display: flex; align-items: center; justify-content: center; height: 100%; min-width: 0; }
    .mix-seg-pct { font-size: 11px; font-weight: 800; color: #FFFFFF; letter-spacing: 0.2px; }
    .mix-chips { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 4px 6px; margin-top: 5px; }
    .mix-chip  { display: flex; align-items: baseline; gap: 4px; font-size: 13px;
      white-space: nowrap; min-width: 0; }
    .mix-chip i { width: 9px; height: 9px; border-radius: 50%; display: inline-block; align-self: center; }
    .mix-chip b { font-weight: 800; color: #16202E; }
    .mix-chip-pct { font-weight: 800; color: #1A5FBE; }
    .mix-chip small { font-size: 12px; font-weight: 700; color: #64748B; }
    .trow.gt .mix-chips { grid-template-columns: repeat(5, auto); justify-content: space-between; }
    .mix-chips.on-dark .mix-chip b { color: #FFFFFF; }
    .mix-chips.on-dark .mix-chip-pct { color: #7FB4F0; }
    .mix-chips.on-dark .mix-chip small { color: #9DB2CC; }

    /* Grand total */
    .trow.gt { background: #0D1B2A; border-bottom: none; border-radius: 0 0 5px 5px;
      padding-top: 11px; padding-bottom: 11px; }
    .trow.gt .t-name { color: #FFFFFF; letter-spacing: 0.3px; }
    .trow.gt .t-val  { color: #9DB2CC; }
    .trow.gt .t-cap, .trow.gt .t-amt { color: #4ECB8B; }
    .trow.gt .mix-bar { background: rgba(255,255,255,0.14); }

    /* ================= Side panels ================= */
    .side-panel { display: flex; flex-direction: column; }
    .donut-wrap { padding: 13px 12px 15px; display: flex; flex-direction: column; align-items: center;
      justify-content: space-around; gap: 12px; flex: 1; }
    .donut-svg  { width: 150px; height: 150px; flex-shrink: 0; }
    .donut-num  { font-size: 12px; font-weight: 800; fill: #0D1B2A; }
    .donut-cap  { font-size: 4.6px; font-weight: 800; fill: #64748B; letter-spacing: 0.4px; }
    .donut-legend { width: 100%; display: flex; flex-direction: column; gap: 7px; }
    .dl-row { display: flex; align-items: center; gap: 8px; font-size: 16px; }
    .dl-dot { width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .dl-lbl { flex: 1; font-weight: 700; color: #16202E; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; }
    .dl-txn { font-weight: 700; color: #94A3B8; }
    .dl-pct { font-weight: 800; color: #0D1B2A; min-width: 46px; text-align: right; }

    .pm-list { padding: 12px 13px 14px; display: flex; flex-direction: column;
      justify-content: space-around; gap: 12px; flex: 1; }
    .pm-top  { display: flex; align-items: center; gap: 8px; margin-bottom: 5px; }
    .pm-dot  { width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .pm-label { flex: 1; font-size: 17px; font-weight: 800; color: #0D1B2A; }
    .pm-frac  { font-size: 15px; font-weight: 700; color: #64748B; }
    .pm-rate  { font-size: 18px; font-weight: 800; min-width: 52px; text-align: right; }
    .pm-track { height: 7px; background: #EEF2F7; border-radius: 4px; overflow: hidden; margin-bottom: 4px; }
    .pm-fill  { height: 100%; border-radius: 4px; }
    .pm-sub   { font-size: 14px; font-weight: 700; color: #94A3B8; }

    .notice { display: flex; gap: 9px; align-items: flex-start; background: #FDF6EC;
      border: 1px solid #F0DCC0; border-left: 4px solid #C77700;
      border-radius: 5px; padding: 9px 11px; }
    .notice-icon { width: 17px; height: 17px; border-radius: 50%; background: #C77700;
      color: #FFFFFF; font-size: 12px; font-weight: 800; text-align: center; line-height: 17px; flex-shrink: 0; }
    .notice-text { font-size: 14px; font-weight: 700; color: #7A5A2E; line-height: 1.45; }
    .notice-text b { color: #A8531B; }

    /* ================= Footer ================= */
    .foot { display: flex; justify-content: space-between; align-items: center;
      margin-top: 9px; padding-top: 7px; border-top: 1px solid #E2E8F0;
      font-size: 14px; font-weight: 700; color: #94A3B8; letter-spacing: 0.3px; }

    @media print {
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      html, body { width: 1324px; height: 836px; overflow: hidden; }
      #report-root { page-break-inside: avoid; break-inside: avoid; }
    }
${dense ? DENSE_MODE_CSS : ROOMY_MODE_CSS}  </style>
</head>
<body>
<div id="report-root">

  <div class="masthead">
    <div class="mh-plate"><img class="brand-logo" src="${VEPAY_LOGO_DATA_URI}" alt="PayFlow" /></div>
    <div class="mh-right">
      <div class="mh-title">ENBD End-of-Day Settlement Report</div>
      <div class="mh-period">Daily settlement cycle &middot; ${esc(dateRange)}</div>
      <div class="mh-meta">
        <span>Currency AED</span><i></i>
        <span>${esc(int(cards.totalTxn))} total requests</span><i></i>
        <span>Generated ${esc(this.generatedStamp())}</span>
      </div>
    </div>
  </div>
  <div class="mh-accent"></div>

  <div class="kpi-row">
    <div class="kpi">
      <div class="kpi-label">Captured Volume</div>
      <div class="kpi-value"><span class="cur">AED</span>${esc(fmt(cards.capturedAmount))}</div>
      <div class="kpi-sub">of AED ${esc(fmt(cards.totalAmount))} attempted &middot; <b>${volByValue}%</b> by value</div>
      <div class="kpi-meter"><span style="width:${volByValue}%"></span></div>
    </div>
    <div class="kpi k-ok">
      <div class="kpi-label">Capture Success Rate</div>
      <div class="kpi-value v-ok">${esc(String(cards.successPercent))}%</div>
      <div class="kpi-sub"><b>${esc(int(cards.capturedTxn))}</b> captured of ${esc(int(cards.totalTxn))} requests</div>
      <div class="kpi-meter"><span style="width:${cards.successPercent}%;background:#3CB371"></span></div>
    </div>
    <div class="kpi k-warn">
      <div class="kpi-label">Cancellations</div>
      <div class="kpi-value v-warn">${esc(int(cards.droppedTxn))}</div>
      <div class="kpi-sub"><b>${esc(String(cards.droppedPercent))}%</b> of requests dropped before capture</div>
      <div class="kpi-meter"><span style="width:${cards.droppedPercent}%;background:#C77700"></span></div>
    </div>
    <div class="kpi k-info">
      <div class="kpi-label">Refunds</div>
      <div class="kpi-value v-info">${esc(int(cards.refundedTxn))}</div>
      <div class="kpi-sub">AED ${esc(fmt(cards.refundedAmount || 0))} refunded &middot; <b>${esc(String(cards.refundedPercent))}%</b> of requests</div>
      <div class="kpi-meter"><span style="width:${cards.refundedPercent}%;background:#5A7391"></span></div>
    </div>
  </div>

  <div class="main">
    <div class="col-main">
      <div class="panel table-panel">
        <div class="panel-hdr">
          <span>Terminal Settlement Breakdown</span>
          <span class="hdr-note">attempted vs captured</span>
          <span class="panel-legend">${mixLegend}</span>
        </div>
        <div class="thead">
          <span></span><span>Terminal</span><span>Attempted</span><span>Captured</span>
          <span>AED Captured</span><span>Capture Rate</span>
        </div>
        <div class="trows">${terminalRows}</div>
        ${gtRowHtml}
      </div>
    </div>

    <div class="col-side">
      ${donutHtml}
      ${noticeHtml}
      <div class="panel side-panel">
        <div class="panel-hdr"><span>Capture Rate by Method</span></div>
        <div class="pm-list">${pmItems}</div>
      </div>
    </div>
  </div>

  <div class="foot">
    <span>Strictly Confidential &mdash; Vernost Tech Ventures Pvt. Ltd.</span>
    <span>Generated ${esc(this.generatedStamp())} &middot; Amounts in AED</span>
  </div>

</div>
<script src="${window.location.origin}/eod-report-print.js"></script>
</body>
</html>`;

    const printWindow = window.open('', '_blank', 'width=1400,height=900');
    // The export is done once the window is handed off; always clear the flag.
    this.isExporting = false;
    if (printWindow) {
      printWindow.document.open();
      printWindow.document.write(html);
      printWindow.document.close();

      // The PDF is generated client-side (print window), so no server request is
      // made for the download itself — fire the audit beacon so the activity log
      // records this export like other report exports. Fire-and-forget: a failure
      // must never surface to the user or break the download.
      this.apiService
        .post(`${environment.apiUrl}/base/eod-report/export-log`, {
          format: 'pdf',
          from_date: this.search_filter.from_date,
          to_date: this.search_filter.to_date
        })
        .pipe(catchError(() => of(null)))
        .subscribe();
    } else {
      this.showToastMessage('Popup blocked. Please allow popups for this site.', 'error');
    }
  }

  downloadExcel(): void {
    this.showToastMessage('Excel download has been removed. Please use PDF download.', 'info');
  }

  toggleDownloadMenu(): void {
    this.showDownloadMenu = !this.showDownloadMenu;
  }

  showToastMessage(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = message;
    this.toastType    = type;
    this.showToast    = true;
  }

  resetFilters(): void {
    if (this.isLoading || this.isResetting) return;

    const today = new Date();
    this.search_filter.from_date = this.datePipe.transform(today, 'yyyy-MM-dd') ?? this.search_filter.from_date;
    this.search_filter.to_date   = this.datePipe.transform(today, 'yyyy-MM-dd') ?? this.search_filter.to_date;

    this.fetchReport();
  }

  onToastClosed(): void {
    this.showToast = false;
  }
}
