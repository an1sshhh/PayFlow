import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, of, takeUntil } from 'rxjs';
import { catchError } from 'rxjs/operators';

// VMS Components
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';

// Services
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

export interface EodRow {
  api_key: string;
  terminal_name: string;
  totalAmount: number;
  capturedAmount: number;
  successPercent: number;
  totalTxn: number;
  capturedTxn: number;
  cashAmount: number; cashTxn: number;
  cashPtsAmount: number; cashPtsTxn: number;
  pointsAmount: number; pointsTxn: number;
  emiAmount: number; emiTxn: number;
  ptpAmount: number; ptpTxn: number;
  // Captured-only per-method txn + amount (Payments Breakdown shows captured only)
  cashCapTxn?: number;
  cashCapAmount?: number;
  cashPtsCapTxn?: number;
  cashPtsCapAmount?: number;
  pointsCapTxn?: number;
  pointsCapAmount?: number;
  emiCapTxn?: number;
  emiCapAmount?: number;
  ptpCapTxn?: number;
  ptpCapAmount?: number;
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

@Component({
  selector: 'app-enbd-eod',
  standalone: true,
  imports: [CommonModule, FormsModule, VmsSpinnerComponent, VmsToastComponent],
  templateUrl: './enbd-eod.component.html',
  styleUrls: ['./enbd-eod.component.scss'],
  providers: [DatePipe]
})
export class EnbdEodComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr        = inject(ChangeDetectorRef);
  private readonly datePipe   = inject(DatePipe);

  /** PayFlow brand logo (src/assets/images/payflowlogo.svg) inlined as a data URI so it
   * renders inside the print/PDF popup, which has no access to bundled assets. */
  private readonly payflowLogoDataUri = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxOTIiIGhlaWdodD0iMTA0IiB2aWV3Qm94PSIwIDAgMTkyIDEwNCI+DQogIDxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDE2IDMyKSBzY2FsZSgxKSI+DQogIDxkZWZzPg0KICAgIDxsaW5lYXJHcmFkaWVudCBpZD0iZm9sZCIgeDI9IjAuOCIgeTI9IjEiPg0KICAgICAgPHN0b3Agc3RvcC1jb2xvcj0iIzYzY2FmZiIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzI3NjZmYSIvPg0KICAgIDwvbGluZWFyR3JhZGllbnQ+DQogIDwvZGVmcz4NCiAgPHBhdGggZmlsbD0idXJsKCNmb2xkKSIgZD0iTTggM2gxOGExMSAxMSAwIDAgMSAwIDIySDE1bDItOGg5YTMgMyAwIDAgMCAwLTZINnoiLz4NCiAgPHBhdGggZmlsbD0iIzQzODZmZiIgZD0iTTUgMTVoOUw5IDM3SDB6IiB0cmFuc2Zvcm09InRyYW5zbGF0ZSgyKSIvPg0KICA8cGF0aCBmaWxsPSIjNGFlMmJiIiBkPSJNMTQgMjloMTBsLTkgOGgtM3oiLz4NCiAgPC9nPg0KICA8dGV4dCB4PSI2NCIgeT0iNjEuOCIgZmlsbD0iIzBkMWIyYSIgZm9udC1mYW1pbHk9IkFyaWFsLCBIZWx2ZXRpY2EsIHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMjgiIGZvbnQtd2VpZ2h0PSI3MDAiIGxldHRlci1zcGFjaW5nPSItMSI+UGF5RmxvdzwvdGV4dD4NCjwvc3ZnPg0K';
  private readonly destroy$   = new Subject<void>();

  readonly API_URL = environment.apiUrl;

  // State
  isLoading  = false;
  hasFetched = false;

  // Data
  cards: EodCards = { totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0, droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0, refundedPercent: 0, totalTxn: 0 };
  rows:   EodRow[]          = [];
  grandTotal: EodRow | null = null;
  paymentMethods: EodPaymentMethod[] = [];

  // Current filters from parent view.component
  private currentFilters: any = {};

  // Toast
  showToast    = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  // ── Lifecycle ───────────────────────────────────────────────────────────
  ngOnInit(): void {
    window.addEventListener('applyReportFilters', this.onApplyFilters);
    window.addEventListener('resetReportFilters', this.onResetFilters);

    // Restore cached filters
    const stored = localStorage.getItem('reportFilters');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (!parsed.reportType || parsed.reportType === 'enbd-eod') {
          this.currentFilters = parsed;
        }
      } catch (_) {}
    }

    // Auto-fetch on mount with defaults (today)
    this.fetchReport();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.onApplyFilters);
    window.removeEventListener('resetReportFilters', this.onResetFilters);
  }

  // ── Parent filter events ────────────────────────────────────────────────
  private onApplyFilters = (e: any): void => {
    const detail = e.detail || {};
    if (detail.reportType && detail.reportType !== 'enbd-eod') return;
    this.currentFilters = detail;
    this.fetchReport();
  };

  private onResetFilters = (e: any): void => {
    const detail = e?.detail || {};
    if (detail.reportType && detail.reportType !== 'enbd-eod') return;
    this.currentFilters = {};
    this.hasFetched = false;
    this.rows = [];
    this.grandTotal = null;
    this.paymentMethods = [];
    this.cards = { totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0, droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0, refundedPercent: 0, totalTxn: 0 };
    this.cdr.detectChanges();
  };

  // ── Fetch ───────────────────────────────────────────────────────────────
  fetchReport(): void {
    if (this.isLoading) return;

    this.isLoading  = true;
    this.hasFetched = false;
    this.cdr.detectChanges();

    const params: string[] = [];
    const f = this.currentFilters;
    if (f.from_date) params.push(`from_date=${f.from_date}`);
    if (f.to_date)   params.push(`to_date=${f.to_date}`);
    const qs = params.length ? `?${params.join('&')}` : '';

    // Use fetch() with credentials — same pattern as the old /base/eod-report.
    // ApiService.get() goes through the encryption interceptor which breaks plain GET.
    fetch(`${this.API_URL}/reports/view/enbd-eod${qs}`, {
      method: 'GET',
      credentials: 'include'
    })
      .then(r => r.json())
      .then((res: any) => {
        if (res?.status && res?.data) {
          this.cards          = res.data.cards;
          this.rows           = res.data.rows || [];
          this.paymentMethods = res.data.paymentMethods || [];
          this.computeGrandTotal();
        } else {
          this.rows = []; this.grandTotal = null; this.paymentMethods = [];
          this.cards = { totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0, droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0, refundedPercent: 0, totalTxn: 0 };
        }
        this.hasFetched = true;
        this.isLoading  = false;
        this.cdr.detectChanges();
      })
      .catch(() => {
        this.showToastMsg('Failed to fetch EOD report data.', 'error');
        this.isLoading  = false;
        this.hasFetched = true;
        this.cdr.detectChanges();
      });
  }

  // ── Grand Total ──────────────────────────────────────────────────────────
  computeGrandTotal(): void {
    if (!this.rows.length) { this.grandTotal = null; return; }
    const gt: EodRow = {
      api_key: '', terminal_name: 'GRAND TOTAL',
      cashAmount: 0, cashTxn: 0, cashPtsAmount: 0, cashPtsTxn: 0,
      pointsAmount: 0, pointsTxn: 0, emiAmount: 0, emiTxn: 0, ptpAmount: 0, ptpTxn: 0,
      cashCapTxn: 0, cashCapAmount: 0, cashPtsCapTxn: 0, cashPtsCapAmount: 0,
      pointsCapTxn: 0, pointsCapAmount: 0, emiCapTxn: 0, emiCapAmount: 0,
      ptpCapTxn: 0, ptpCapAmount: 0,
      totalAmount: 0, capturedAmount: 0, successPercent: 0, totalTxn: 0, capturedTxn: 0
    } as EodRow;
    for (const r of this.rows) {
      gt.cashAmount     += r.cashAmount || 0;
      gt.cashTxn        += r.cashTxn || 0;
      gt.cashPtsAmount  += r.cashPtsAmount || 0;
      gt.cashPtsTxn     += r.cashPtsTxn || 0;
      gt.pointsAmount   += r.pointsAmount || 0;
      gt.pointsTxn      += r.pointsTxn || 0;
      gt.emiAmount      += r.emiAmount || 0;
      gt.emiTxn         += r.emiTxn || 0;
      gt.ptpAmount      += r.ptpAmount || 0;
      gt.ptpTxn         += r.ptpTxn || 0;
      gt.cashCapTxn      = (gt.cashCapTxn || 0) + (r.cashCapTxn || 0);
      gt.cashCapAmount   = (gt.cashCapAmount || 0) + (r.cashCapAmount || 0);
      gt.cashPtsCapTxn   = (gt.cashPtsCapTxn || 0) + (r.cashPtsCapTxn || 0);
      gt.cashPtsCapAmount = (gt.cashPtsCapAmount || 0) + (r.cashPtsCapAmount || 0);
      gt.pointsCapTxn    = (gt.pointsCapTxn || 0) + (r.pointsCapTxn || 0);
      gt.pointsCapAmount = (gt.pointsCapAmount || 0) + (r.pointsCapAmount || 0);
      gt.emiCapTxn       = (gt.emiCapTxn || 0) + (r.emiCapTxn || 0);
      gt.emiCapAmount    = (gt.emiCapAmount || 0) + (r.emiCapAmount || 0);
      gt.ptpCapTxn       = (gt.ptpCapTxn || 0) + (r.ptpCapTxn || 0);
      gt.ptpCapAmount    = (gt.ptpCapAmount || 0) + (r.ptpCapAmount || 0);
      gt.totalAmount    += r.totalAmount;
      gt.capturedAmount += r.capturedAmount;
      gt.totalTxn       += r.totalTxn;
      gt.capturedTxn    += r.capturedTxn;
    }
    gt.successPercent = gt.totalTxn > 0 ? +((gt.capturedTxn / gt.totalTxn) * 100).toFixed(1) : 0;
    this.grandTotal = gt;
  }

  // ── PDF helpers ──────────────────────────────────────────────────────────
  /** Escape HTML to prevent XSS in the generated print document. */
  private escapeHtml(value: string): string {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** Capture-rate colour used across the PDF export, mirroring getSuccessClass thresholds. */
  private pdfRateColor(percent: number): string {
    // >60% green, 50-60% amber, <50% red
    if (percent > 60) return '#16a34a';
    if (percent >= 50) return '#d97706';
    return '#304e70';
  }

  /** Payments Breakdown cards for the PDF, matching the on-screen bar. */
  private buildPmMixHtml(row: EodRow): string {
    const textColor = '#0f172a';
    const subColor  = '#0f172a';
    const chipBg    = '#f8fafc';
    const borderCol = '#4384de';
    const shadow    = '0 1px 3px rgba(15,23,42,0.12)';
    const segAccent = '#4384de';

    const methods: { key: string; label: string; txn: number; amount: number }[] = [
      { key: 'cash',    label: 'Cash',        txn: row.cashCapTxn    || 0, amount: row.cashCapAmount    || 0 },
      { key: 'cashPts', label: 'Cash+Points', txn: row.cashPtsCapTxn || 0, amount: row.cashPtsCapAmount || 0 },
      { key: 'points',  label: 'Points',      txn: row.pointsCapTxn  || 0, amount: row.pointsCapAmount  || 0 },
      { key: 'emi',     label: 'EMI',         txn: row.emiCapTxn     || 0, amount: row.emiCapAmount     || 0 },
      { key: 'ptp',     label: 'EPP',         txn: row.ptpCapTxn     || 0, amount: row.ptpCapAmount     || 0 }
    ];

    const segs = methods
      .filter(m => m.txn > 0)
      .map(m =>
        `<span class="pm-seg" style="color:${textColor};background:${chipBg};border:1px solid ${borderCol};border-left:3px solid ${segAccent};box-shadow:${shadow};">`
        + `<span class="pm-seg-head"><span class="pm-seg-dot" style="background:${segAccent}"></span>${m.label} ${this.getTerminalPmPercent(row, m.key)}%</span>`
        + `<small style="color:${subColor}">${m.txn} txn &middot; AED ${this.formatAmount(m.amount)}</small></span>`
      );

    return `<span class="pm-mix-bar">${segs.join('')}</span>`;
  }

  /**
   * One terminal card for the PDF: name plus the four metrics on a single line,
   * with the Payments Breakdown cards spanning the card width underneath.
   */
  private buildTerminalCardHtml(row: EodRow, isGrandTotal = false, index = 0): string {
    const esc = (v: string | number) => this.escapeHtml(String(v));
    const rate = this.pdfRateColor(row.successPercent);

    const classes = ['tcard'];
    if (isGrandTotal) classes.push('gt');
    else if (row.totalTxn === 0) classes.push('zero');

    const capColor    = isGrandTotal ? '#b45309' : rate;
    const amountColor = isGrandTotal ? '#b45309' : '#1a2b4a';
    const rateColor   = isGrandTotal ? '#1a2b4a' : rate;

    const bgStyle    = isGrandTotal
      ? ' style="background:linear-gradient(135deg,#eef2ff 0%,#e0e7ff 55%,#c7d2fe 100%);border:1.6px solid #4384de;border-left:6px solid #2161ba;box-shadow:0 0 0 2px rgba(99,102,241,0.18),0 4px 12px rgba(67,56,202,0.28)"'
      : ` style="background:${this.getTerminalBg(index)};border-left:5px solid ${this.getTerminalBorder(index)}"`;
    const trackColor = isGrandTotal ? 'rgba(99,102,241,0.18)' : '#e5e7eb';
    const fillColor  = isGrandTotal ? '#b45309' : rate;

    const amountHtml = row.capturedAmount > 0 ? esc(this.formatAmount(row.capturedAmount)) : '&mdash;';
    const name = isGrandTotal ? '<span class="gt-badge">TOTAL</span>Grand Total' : esc(row.terminal_name);

    return `
    <div class="${classes.join(' ')}"${bgStyle}>
      <div class="tc-top">
        <div class="tc-name">${name}</div>
        <div class="tc-metrics">
          <div class="tc-stat">
            <span class="tc-lbl">ATM TXNS</span>
            <span class="tc-val">${row.totalTxn.toLocaleString()}</span>
            <span class="tc-sub">${row.totalTxn.toLocaleString()} txns</span>
          </div>
          <div class="tc-stat">
            <span class="tc-lbl">CAP TXNS</span>
            <span class="tc-val" style="color:${capColor}">${row.capturedTxn.toLocaleString()}</span>
            <span class="tc-sub">${row.capturedTxn.toLocaleString()} of ${row.totalTxn.toLocaleString()}</span>
          </div>
          <div class="tc-stat">
            <span class="tc-lbl">AED CAPTURED</span>
            <span class="tc-val" style="color:${amountColor}">${amountHtml}</span>
            <span class="tc-sub">AED ${esc(this.formatAmount(row.capturedAmount))}</span>
          </div>
          <div class="tc-stat rate-stat">
            <span class="tc-lbl">CAPTURE RATE</span>
            <span class="rate-mini">
              <span class="rate-mini-track" style="background:${trackColor}"><span class="rate-mini-fill" style="width:${row.successPercent}%;background:${fillColor}"></span></span>
              <span class="rate-mini-val" style="color:${rateColor}">${row.successPercent}%</span>
            </span>
          </div>
        </div>
        <div class="tc-mix">
          ${this.buildPmMixHtml(row)}
        </div>
      </div>
    </div>`;
  }

  // ── PDF Download ─────────────────────────────────────────────────────────
  downloadPdf(): void {
    if (!this.rows.length) { this.showToastMsg('No data to download.', 'warning'); return; }

    const esc = (v: string | number) => this.escapeHtml(String(v));
    const fmt = (v: number) => this.formatAmount(v);
    const rateColor = (p: number) => this.pdfRateColor(p);

    const f = this.currentFilters;
    const from  = f.from_date || this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
    const to    = f.to_date   || this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
    const fromL = this.datePipe.transform(from, 'dd MMM yyyy') || from;
    const toL   = this.datePipe.transform(to,   'dd MMM yyyy') || to;
    const dateRange = fromL === toL ? fromL : `${fromL} \u2013 ${toL}`;

    // ---- Breakdown cards: one card per terminal, same as the screen layout ----
    const terminalCards = this.rows.map((r, i) => this.buildTerminalCardHtml(r, false, i)).join('');
    const gtCard = this.grandTotal ? this.buildTerminalCardHtml(this.grandTotal, true) : '';

    const pmItems = this.paymentMethods.map(pm => {
      const label = this.getPaymentMethodLabel(pm.payment_type);
      const color = this.getPaymentMethodColor(pm.payment_type);
      const rc    = rateColor(pm.captureRate);
      const barBg = pm.captureRate === 0 ? '#e5e7eb' : color;
      return `
      <div class="pm-item">
        <div class="pm-row-top">
          <span class="pm-dot" style="background:${esc(color)}"></span>
          <span class="pm-label">${esc(label)}</span>
          <span class="pm-frac">${pm.capturedTxn}/${pm.totalTxn}</span>
          <span class="pm-rate" style="color:${rc}">${pm.captureRate}%</span>
        </div>
        <div class="pm-bar-track"><div class="pm-bar-fill" style="width:${pm.captureRate}%;background:${barBg}"></div></div>
        <div class="pm-sub">AED ${esc(fmt(pm.totalAmount))} attempted &middot; AED ${esc(fmt(pm.capturedAmount))} captured</div>
      </div>`;
    }).join('');

    const emiAlertHtml = this.emiAlert ? `
    <div class="emi-alert">
      <div class="emi-alert-title">&#9888; EMI FAILURE ALERT</div>
      <div class="emi-alert-body">${this.emiAlert.totalTxn} EMI txns &middot; AED ${esc(fmt(this.emiAlert.totalAmount))} &middot; ${this.emiAlert.captureRate}% capture</div>
    </div>` : '';

    const volByValue = this.cards.totalAmount > 0 ? ((this.cards.capturedAmount / this.cards.totalAmount) * 100).toFixed(1) : '0.0';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <title>EOD Settlement Report \u2013 ${esc(dateRange)}</title>
  <style>
    @page { size: 1400px 900px; margin: 8mm 10mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { overflow: hidden; }
    /* Deterministic font stack — see eod-report.component.ts / the scheduler PDF.
       'Liberation Sans' is metric-compatible with Arial and present on Linux. */
    body { font-family: 'Liberation Sans', Arial, 'DejaVu Sans', Helvetica, sans-serif;
      text-rendering: geometricPrecision; -webkit-font-smoothing: antialiased;
      font-size: 10px; color: #111827; background: #fff;
      width: 1324px; height: 836px; overflow: hidden; }
    /* Design width is intentionally NARROWER than the 1324px page so fitAndPrint()
       can scale the report UP until it fills the full page width. A root fixed at
       the page width would pin the scale at 1.0 and leave the right side empty. */
    #report-root { transform-origin: top left; width: 1000px; }

    .report-header { display: flex; justify-content: space-between; align-items: center;
      padding-bottom: 6px; border-bottom: 2px solid #1a2b4a; margin-bottom: 8px; }
    .brand-logo { height: 52px; width: auto; display: block; }
    .report-meta { text-align: right; }
    .report-meta .r-title { font-size: 14px; font-weight: 700; color: #1a2b4a; }
    .report-meta .r-sub { font-size: 11px; font-weight: 700; color: #334155; margin-top: 3px; }

    /* ---- Top summary cards, four across ---- */
    .top-cards { display: flex; gap: 6px; margin-bottom: 6px; }
    .top-cards .card { flex: 1; min-width: 0; }

    /* ---- Main section: breakdown cards left, PM capture rate right ---- */
    /* stretch (not flex-start) so the right column grows to the same height as the
       MERCHANT CAPTURE BREAKDOWN table. With few terminals the table is short, but
       the PAYMENT METHOD panel + donut still extend to match it instead of stopping
       early. */
    .main-section { display: flex; gap: 8px; align-items: stretch; }
    .col-left { flex: 1; min-width: 0; }
    /* Percentage (not a fixed px) so the PAYMENT METHOD panel + donut stay wide
       no matter what design width the width-driven fit settles on. */
    .col-pm { width: 19%; flex-shrink: 0; display: flex; flex-direction: column; }
    /* Fill the stretched column so the panel is as tall as the table beside it. */
    .col-pm .pm-panel { flex: 1; display: flex; flex-direction: column; }
    .col-pm .pm-list { flex: 1; }

    .panel { border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; }
    /* Table title — sized so it stays legible without zooming into the PDF. */
    .panel-hdr { background: #eef2f7; padding: 8px 14px; font-size: 23px; font-weight: 800;
      color: #1a2b4a; letter-spacing: 0.3px; text-transform: uppercase; border-bottom: 1px solid #e5e7eb; }

    /* ---- Terminal cards ---- */
    .tcards { padding: 6px; display: flex; flex-direction: column; gap: 9px; }
    .tcard { border: 1.2px solid #cbd5e1; border-radius: 6px; padding: 9px 12px; page-break-inside: avoid; box-shadow: 0 1px 3px rgba(15,23,42,0.12); }
    .tcard.zero { }
    .tcard.gt { position: relative; background: linear-gradient(135deg, #eef2ff 0%, #e0e7ff 55%, #c7d2fe 100%);
      border: 1.6px solid #4384de; border-left: 6px solid #2161ba; border-radius: 8px; padding: 6px 10px 5px;
      box-shadow: 0 0 0 2px rgba(99,102,241,0.18), 0 4px 12px rgba(67,56,202,0.28); overflow: hidden; }
    .tcard.gt::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
      background: linear-gradient(90deg, #2161ba 0%, #4384de 50%, #818cf8 100%); }
    .gt-badge { display: inline-block; background: linear-gradient(135deg, #2161ba 0%, #4384de 100%); color: #fff;
      font-size: 8.5px; font-weight: 800; letter-spacing: 0.6px; padding: 2px 5px; border-radius: 4px; margin-right: 5px;
      vertical-align: middle; box-shadow: 0 1px 2px rgba(67,56,202,0.4); text-transform: uppercase; }
    /* Name in column 1; metrics and mix bar share column 2 so the Payments
       Breakdown cards line up under the metrics. */
    .tc-top { display: grid; grid-template-columns: 210px minmax(0, 1fr); align-items: center; column-gap: 14px; row-gap: 2px; }
    .tc-name { grid-column: 1; grid-row: 1; font-size: 23px; font-weight: 800; color: #111827; }
    .tcard.gt .tc-name { color: #16427e; font-size: 26px; font-weight: 800; letter-spacing: 0.3px; text-shadow: 0 1px 0 rgba(255,255,255,0.6); }
    .tc-metrics { grid-column: 2; grid-row: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); align-items: center; gap: 14px; }
    /* Payments Breakdown band. The heading was removed; the dashed divider alone
       separates it from the metrics row. */
    .tc-mix { grid-column: 1 / -1; grid-row: 2; margin-top: 1px; padding: 3px 0 0; border-top: 1px dashed rgba(15,23,42,0.15); background: transparent; }
    .tcard.gt .tc-mix { border-top-color: rgba(99,102,241,0.25); }
    .tc-stat { min-width: 0; text-align: center; }
    /* Column headers */
    .tc-lbl { display: block; font-size: 17px; font-weight: 800; letter-spacing: 0.3px; color: #334155; }
    .tcard.gt .tc-lbl { color: #334155; }
    /* Row data */
    .tc-val { display: block; font-size: 23px; font-weight: 800; color: #0f172a; white-space: nowrap; }
    .tcard.gt .tc-val { color: #16427e; font-weight: 800; }
    .tc-sub { display: block; font-size: 15px; font-weight: 700; color: #334155; white-space: nowrap; margin-top: 1px; }
    .tcard.gt .tc-sub { color: #16427e; }
    .rate-mini { display: flex; align-items: center; justify-content: center; gap: 5px; }
    .rate-mini-track { flex: 1; min-width: 0; max-width: 85px; height: 9px; background: #e5e7eb; border-radius: 5px; overflow: hidden; }
    .rate-mini-fill  { display: block; height: 100%; border-radius: 5px; }
    .rate-mini-val   { font-size: 20px; font-weight: 800; white-space: nowrap; }

    /* Payments Breakdown cards, aligned under the metrics */
    .pm-mix-bar { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 5px; width: 100%; }
    .pm-seg { min-width: 0; padding: 4px 6px; text-align: left; border-radius: 5px;
      font-size: 15px; font-weight: 800; color: #0f172a; line-height: 1.3; overflow: hidden; }
    .pm-seg-head { display: flex; align-items: center; gap: 5px; white-space: nowrap; }
    .pm-seg-dot { display: inline-block; width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .pm-seg small { display: block; margin-top: 2px; padding-left: 5px; font-size: 16px; font-weight: 800; opacity: 1; white-space: nowrap; }

    .pm-panel { border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; }
    .pm-panel-hdr { background: #eef2f7; padding: 6px 10px; font-size: 11px; font-weight: 800;
      color: #1a2b4a; letter-spacing: 0.3px; text-transform: uppercase; border-bottom: 1px solid #e5e7eb; }
    .pm-list { padding: 8px 12px; display: flex; flex-direction: column; gap: 9px; }
    .pm-row-top { display: flex; align-items: center; gap: 7px; margin-bottom: 4px; }
    .pm-dot   { display: inline-block; width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .pm-label { flex: 1; font-size: 14px; font-weight: 700; color: #111827; }
    .pm-frac  { font-size: 12px; font-weight: 800; color: #0f172a; }
    .pm-rate  { font-size: 13px; font-weight: 800; min-width: 40px; text-align: right; }
    .pm-bar-track { height: 6px; background: #f3f4f6; border-radius: 3px; overflow: hidden; margin-bottom: 3px; }
    .pm-bar-fill  { height: 100%; border-radius: 3px; }
    .pm-sub { font-size: 12px; font-weight: 700; color: #0f172a; }
    .emi-alert { margin: 0 10px 8px; background: #eaf0f6; border: 1px solid #becfe3; border-radius: 5px; padding: 6px 10px; }
    .emi-alert-title { font-size: 12.5px; font-weight: 800; color: #28405c; margin-bottom: 2px; }
    .emi-alert-body  { font-size: 10.5px; font-weight: 700; color: #1d2f44; }

    .card { border: 1px solid #e5e7eb; border-radius: 6px; padding: 6px 10px; position: relative; overflow: hidden; }
    .card::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px; }
    .card.vol::before     { background: #1a2b4a; }
    .card.success::before { background: #16a34a; }
    .card.dropped::before { background: #d97706; }
    .card.refunds::before { background: #304e70; }
    .card-label { font-size: 12.5px; font-weight: 800; color: #334155; letter-spacing: 0.3px; text-transform: uppercase; margin-bottom: 4px; }
    .card-value { font-size: 19px; font-weight: 800; margin-bottom: 2px; line-height: 1.1; }
    .card-sub  { font-size: 10.5px; font-weight: 700; color: #334155; margin-top: 2px; }
    .card-sub2 { font-size: 10px; font-weight: 700; color: #475569; margin-top: 1px; }

    @media print {
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      html, body { width: 1324px; height: 836px; overflow: hidden; }
      #report-root { page-break-inside: avoid; break-inside: avoid; }
    }
  </style>
</head>
<body>
<div id="report-root">
  <div class="report-header">
    <img class="brand-logo" src="${this.payflowLogoDataUri}" alt="PayFlow" />
    <div class="report-meta">
      <div class="r-title">End-of-Day Settlement Report</div>
      <div class="r-sub">${esc(dateRange)} &nbsp;&middot;&nbsp; Currency: AED &nbsp;&middot;&nbsp; ${esc(String(this.cards.totalTxn))} total requests</div>
    </div>
  </div>

  <div class="top-cards">
    <div class="card vol">
      <div class="card-label">CAPTURED VOLUME</div>
      <div class="card-value" style="color:#1a2b4a">AED ${esc(fmt(this.cards.capturedAmount))}</div>
      <div class="card-sub">of AED ${esc(fmt(this.cards.totalAmount))} attempted</div>
      <div class="card-sub2">${volByValue}% by value &middot; ${esc(String(this.cards.successPercent))}% by txn count</div>
    </div>
    <div class="card success">
      <div class="card-label">SUCCESS RATE</div>
      <div class="card-value" style="color:${rateColor(this.cards.successPercent)}">${esc(String(this.cards.successPercent))}%</div>
      <div class="card-sub">${esc(String(this.cards.capturedTxn))} of ${esc(String(this.cards.totalTxn))} transactions</div>
    </div>
    <div class="card dropped">
      <div class="card-label">CANCELLATIONS</div>
      <div class="card-value" style="color:#d97706">${esc(String(this.cards.droppedTxn))}</div>
      <div class="card-sub">${esc(String(this.cards.droppedPercent))}% of requests</div>
    </div>
    <div class="card refunds">
      <div class="card-label">REFUNDS</div>
      <div class="card-value" style="color:#304e70">${esc(String(this.cards.refundedTxn))}</div>
      <div class="card-sub">AED ${esc(fmt(this.cards.refundedAmount || 0))} refunded</div>
      <div class="card-sub2">${esc(String(this.cards.refundedPercent))}% of requests</div>
    </div>
  </div>

  <div class="main-section">
    <div class="col-left">
      <div class="panel">
        <div class="panel-hdr">MERCHANT CAPTURE BREAKDOWN &ndash; ATTEMPTED VS CAPTURED</div>
        <div class="tcards">
          ${terminalCards}
          ${gtCard}
        </div>
      </div>
    </div>
    <div class="col-pm">
      <div class="pm-panel">
        <div class="pm-panel-hdr">PAYMENT METHOD &ndash; CAPTURE RATE</div>
        <div class="pm-list">${pmItems}</div>
        ${emiAlertHtml}
      </div>
    </div>
  </div>

  </div>
  <script src="${window.location.origin}/enbd-eod-print.js"></script>
</body>
</html>`;

    const w = window.open('', '_blank', 'width=1500,height=1000');
    if (w) {
      w.document.open(); w.document.write(html); w.document.close();

      // The PDF is generated client-side (print window), so no server request is
      // made for the download itself — fire the audit beacon so the activity log
      // records this export like other report exports. Fire-and-forget: a failure
      // must never surface to the user or break the download.
      this.apiService
        .post(`${this.API_URL}/base/eod-report/export-log`, {
          format: 'pdf',
          from_date: this.currentFilters.from_date || '',
          to_date: this.currentFilters.to_date || ''
        })
        .pipe(catchError(() => of(null)))
        .subscribe();
    } else {
      this.showToastMsg('Popup blocked. Please allow popups for this site.', 'error');
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────
  formatAmount(v: number | undefined): string {
    if (!v) return '0';
    return v.toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  formatCompactAmount(v: number): string {
    if (!v) return '0';
    if (v >= 1_000_000) return (+(v / 1_000_000).toFixed(2)) + 'M';
    if (v >= 1_000)     return (+(v / 1_000).toFixed(1)) + 'K';
    return v.toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  getSuccessClass(p: number): string {
    // >60% green (high), 50-60% amber (medium), <50% red (low)
    if (p > 60) return 'success-high';
    if (p >= 50) return 'success-medium';
    return 'success-low';
  }

  getPaymentMethodLabel(pt: string): string {
    const map: Record<string, string> = { 'CARD': 'Cash', 'Points + CARD': 'Cash+Points', 'Points': 'Points', 'EMI': 'EMI', 'POINT_TO_POINT': 'Point to Point', 'Unknown': 'Dropped' };
    return map[pt] ?? pt;
  }

  getPaymentMethodColor(pt: string): string {
    const map: Record<string, string> = { 'CARD': '#2563eb', 'Points + CARD': '#059669', 'Points': '#32ab93', 'EMI': '#d97706', 'POINT_TO_POINT': '#0891b2', 'Dropped': '#9ca3af' };
    return map[pt] ?? '#9ca3af';
  }

  /** Light, distinct background tint per terminal row (soft pastel palette). */
  private readonly terminalBgPalette = ['#bfdbfe', '#fde68a', '#bbf7d0', '#d9f4ef', '#a5f3fc', '#fed7aa', '#a0c0ee', '#d9f99d', '#dbe5f0', '#dff6f1'];
  getTerminalBg(index: number): string {
    return this.terminalBgPalette[index % this.terminalBgPalette.length];
  }

  /** Matching stronger accent colour for each row's bold left border. */
  private readonly terminalBorderPalette = ['#3b82f6', '#f59e0b', '#22c55e', '#34b39a', '#06b6d4', '#f97316', '#39c4a9', '#84cc16', '#395d85', '#38c1a6'];
  getTerminalBorder(index: number): string {
    return this.terminalBorderPalette[index % this.terminalBorderPalette.length];
  }

  /** Hex colour for the capture-rate mini bar, mirroring getSuccessClass thresholds. */
  getSuccessColor(percent: number): string {
    // >60% green, 50-60% amber, <50% red
    if (percent > 60) return '#16a34a';
    if (percent >= 50) return '#d97706';
    return '#304e70';
  }

  /** Share of captured txns for one payment method within a terminal row. */
  getTerminalPmPercent(row: EodRow, type: string): string {
    // Payments Breakdown shows CAPTURED transactions only (txn count + amount).
    const totalPmTxn = (row.cashCapTxn || 0) + (row.cashPtsCapTxn || 0) + (row.pointsCapTxn || 0) + (row.ptpCapTxn || 0) + (row.emiCapTxn || 0);
    if (totalPmTxn === 0) return '0.0';
    let txn = 0;
    switch (type) {
      case 'cash': txn = row.cashCapTxn || 0; break;
      case 'cashPts': txn = row.cashPtsCapTxn || 0; break;
      case 'points': txn = row.pointsCapTxn || 0; break;
      case 'ptp': txn = row.ptpCapTxn || 0; break;
      case 'emi': txn = row.emiCapTxn || 0; break;
    }
    return ((txn / totalPmTxn) * 100).toFixed(1);
  }

  get emiAlert(): EodPaymentMethod | null {
    const emi = this.paymentMethods.find(p => p.payment_type === 'EMI');
    return (emi && emi.totalTxn > 0 && emi.captureRate === 0) ? emi : null;
  }

  private showToastMsg(msg: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = msg; this.toastType = type; this.showToast = true;
    setTimeout(() => { this.showToast = false; this.cdr.detectChanges(); }, 4000);
  }
}
